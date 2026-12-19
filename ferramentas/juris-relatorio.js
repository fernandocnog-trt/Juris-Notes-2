window.JurisRelatorioManager = (function() {
    let isInitialized = false;

    // Novo Helper: Lê de forma confiável em qual painel estamos (via meta tag)
    function getCurrentModule() {
        const meta = document.querySelector('meta[name="juris-module"]');
        if (meta && meta.content) return meta.content.toLowerCase();
        
        if (document.body.dataset.module) return document.body.dataset.module.toLowerCase();
        
        return 'ro'; // Fallback de segurança
    }

    // Utilitários de acesso ao DOM
    const DOM = {
        v: (id) => document.getElementById(id)?.value.trim() || '____________________',
        sel: (id) => {
            const el = document.getElementById(id);
            return el && el.selectedIndex >= 0 && el.value !== "" 
                ? el.options[el.selectedIndex].text.replace(/\s\(\d\)$/, '') 
                : '____________________';
        },
        lbl: (id) => document.getElementById(id)?.textContent || '',
        val: (id) => document.getElementById(id)?.value || '0',
        show: (id, isVisible) => { 
            const el = document.getElementById(id);
            if (!el) return;
            el.style.display = isVisible ? 'block' : 'none';
            // Saneamento de Dados Estrutural: Evita strings fantasmas
            if (!isVisible) {
                el.querySelectorAll('input, select').forEach(child => {
                    if (child.tagName === 'SELECT') child.selectedIndex = 0;
                    else child.value = '';
                });
            }
        }
    };

    // Máquina de Estado Declarativa
    const CONFIG = {
        modulosPermitidos: {
            'ro': ['RO', 'AP'],
            'ed': ['ED'],
            'ai': ['AI']
        },
        modos: {
            RO: {
                avaliarCondicionais: () => {
                    DOM.show('jr-embargos-detalhes', DOM.val('jr-embargos') !== '0');
                    DOM.show('jr-contrarrazoes-detalhes', DOM.val('jr-contrarrazoes') !== '0');
                },
                gerarTexto: (isAP = false) => {
                    const val_E = isAP ? DOM.v('jr-resultado-ap') : DOM.v('jr-resultado');
                    let out = `[A] NOME DO(A) MAGISTRADO(A): ${DOM.v('jr-magistrado')}
[B] TITULARIDADE: ${DOM.sel('jr-titularidade')}
[C] VARA DE ORIGEM: ${DOM.v('jr-vara')}
${DOM.lbl('lbl-d')}: ${DOM.v('jr-sentenca')}
${DOM.lbl('lbl-e')}: ${val_E}
${DOM.lbl('lbl-f').replace('[F] ', '[F] ')}: ${DOM.sel('jr-recurso')}
${DOM.lbl('lbl-f1')}: ${DOM.v('jr-recurso-fls')}
[G] EMBARGOS DE DECLARAÇÃO: ${DOM.sel('jr-embargos')}`;

                    if (DOM.val('jr-embargos') !== '0') {
                        out += `
[G.1] Fls. de oposição: ${DOM.v('jr-embargos-fls')}
[G.2] Resultado: ${DOM.v('jr-embargos-resultado')}
${DOM.lbl('lbl-g3')}: ${DOM.v('jr-embargos-sentenca')}`;
                    }

                    out += `\n${DOM.lbl('lbl-h')}: ${DOM.sel('jr-contrarrazoes')}`;
                    if (DOM.val('jr-contrarrazoes') !== '0') {
                        out += `\n   ${DOM.lbl('lbl-h1')}: ${DOM.v('jr-contrarrazoes-fls')}`;
                    }
                    return out;
                }
            },
            AP: {
                avaliarCondicionais: () => CONFIG.modos.RO.avaliarCondicionais(),
                gerarTexto: () => CONFIG.modos.RO.gerarTexto(true)
            },
            ED: {
                avaliarCondicionais: () => {
                    const status = DOM.val('jr-ed-contraditorio');
                    DOM.show('jr-ed-contraditorio-detalhes', status !== '0');
                    DOM.show('jr-ed-manifestacao-container', status === '1'); 
                },
                gerarTexto: () => {
                    let out = `[A] EMBARGANTE: ${DOM.sel('jr-ed-embargante')}
[A.1] Fls. e Id dos Embargos: ${DOM.v('jr-ed-fls')}
[B] ACÓRDÃO EMBARGADO (Fls. e ID): ${DOM.v('jr-ed-acordao')}
[C] VÍCIOS ALEGADOS: ${DOM.v('jr-ed-vicios')}
[D] CONTRADITÓRIO / EFEITO MODIFICATIVO: ${DOM.sel('jr-ed-contraditorio')}`;

                    const statusD = DOM.val('jr-ed-contraditorio');
                    if (statusD !== '0') {
                        out += `\n   [D.1] Fls. e Id do Despacho de intimação: ${DOM.v('jr-ed-despacho-fls')}`;
                        if (statusD === '1') {
                            out += `\n   [D.2] Fls. e Id da Manifestação: ${DOM.v('jr-ed-manifestacao-fls')}`;
                        }
                    }
                    return out;
                }
            },
            AI: {
                avaliarCondicionais: () => {
                    DOM.show('jr-ai-contraminuta-detalhes', DOM.val('jr-ai-contraminuta') !== '0');
                    DOM.show('jr-ai-contrarraz-detalhes', DOM.val('jr-ai-contrarraz') !== '0');
                },
                gerarTexto: () => {
                    let out = `[A] AGRAVANTE (Quem teve o recurso trancado): ${DOM.sel('jr-ai-agravante')}
[A.1] Fls. e Id do(s) Agravo(s) de Instrumento: ${DOM.v('jr-ai-fls')}
[B] RECURSO DENEGADO: ${DOM.v('jr-ai-recurso')}
[C] DESPACHO DENEGATÓRIO (Fls. e ID): ${DOM.v('jr-ai-despacho')}
[D] CONTRAMINUTA AO AGRAVO (Fls. e ID): ${DOM.sel('jr-ai-contraminuta')}`;

                    if (DOM.val('jr-ai-contraminuta') !== '0') {
                        out += `\n   [D.1] Fls. e Id da Contraminuta: ${DOM.v('jr-ai-contraminuta-fls')}`;
                    }

                    out += `\n[E] CONTRARRAZÕES AO RECURSO PRINCIPAL: ${DOM.sel('jr-ai-contrarraz')}`;
                    if (DOM.val('jr-ai-contrarraz') !== '0') {
                        out += `\n   [E.1] Fls. e Id das Contrarrazões: ${DOM.v('jr-ai-contrarraz-fls')}`;
                    }
                    return out;
                }
            }
        }
    };

    const MAX_PROCESS_DRAFTS = 30;
    const DRAFT_INDEX_KEY = 'juris_relatorio_draft_index';
    let _sincronizando = false;
    let _snapshotPreSync = null;

    function getNamespaceKey() {
        const moduloAtivo = getCurrentModule();
        const procCurto = (typeof window.getNumeroProcessoCurto === 'function' && window.getNumeroProcessoCurto())
            || (typeof window.BackupManager?.getProcessoId === 'function' && window.BackupManager.getProcessoId())
            || '';
        const sufixo = procCurto ? `_${String(procCurto).replace(/[^a-zA-Z0-9_-]/g, '_')}` : '';
        return `juris_relatorio_draft_${moduloAtivo}${sufixo}`;
    }

    function _registrarUsoChaveDraft(chave) {
        try {
            const lista = JSON.parse(localStorage.getItem(DRAFT_INDEX_KEY) || '[]');
            const filtrada = Array.isArray(lista) ? lista.filter(k => k !== chave) : [];
            filtrada.push(chave);
            while (filtrada.length > MAX_PROCESS_DRAFTS) {
                const maisAntiga = filtrada.shift();
                if (maisAntiga) localStorage.removeItem(maisAntiga);
            }
            localStorage.setItem(DRAFT_INDEX_KEY, JSON.stringify(filtrada));
        } catch (_) {}
    }

    const SELECTS_CONDICIONAIS_SYNC = ['jr-embargos', 'jr-contrarrazoes', 'jr-ed-contraditorio', 'jr-ai-contraminuta', 'jr-ai-contrarraz'];

    function _obterColetorModo(modo) {
        if (modo === 'RO' && typeof window.JurisRelatorioBridge?.coletarDadosRO === 'function') {
            return window.JurisRelatorioBridge.coletarDadosRO;
        }
        if (modo === 'ED' && typeof window.JurisRelatorioBridge?.coletarDadosED === 'function') {
            return window.JurisRelatorioBridge.coletarDadosED;
        }
        if (modo === 'AI' && typeof window.JurisRelatorioBridge?.coletarDadosAI === 'function') {
            return window.JurisRelatorioBridge.coletarDadosAI;
        }
        return null;
    }

    function _limparFeedbackSync() {
        const box = document.getElementById('jr-sync-feedback');
        if (!box) return;
        box.hidden = true;
        box.className = 'jr-sync-feedback';
        box.replaceChildren();
    }

    function _capturarSnapshotFormulario() {
        const snap = {};
        document.querySelectorAll('#jr-relatorio-form input:not(:disabled), #jr-relatorio-form select:not(:disabled)').forEach(el => {
            if (el.type === 'radio') {
                if (el.checked) snap[el.name] = el.value;
            } else if (el.id) {
                snap[el.id] = el.value;
            }
        });
        return snap;
    }

    function _restaurarSnapshotPreSync() {
        if (!_snapshotPreSync) return;
        const snap = _snapshotPreSync;
        _snapshotPreSync = null;

        // 1. Restaura selects condicionais primeiro para reabrir blocos ocultados antes de preencher filhos
        SELECTS_CONDICIONAIS_SYNC.forEach(id => {
            const el = document.getElementById(id);
            if (el && snap[id] !== undefined) el.value = snap[id];
        });
        processarCondicionais();

        // 2. Restaura todos os demais valores
        Object.entries(snap).forEach(([key, val]) => {
            if (key === 'jr_tipo' || SELECTS_CONDICIONAIS_SYNC.includes(key)) return;
            const el = document.getElementById(key);
            if (el) el.value = val;
        });

        processarCondicionais();
        salvarDados();
        _limparFeedbackSync();
        if (typeof window.exibirToast === 'function') {
            window.exibirToast('Campos restaurados ao estado anterior à sincronização.', 'info');
        }
    }

    function _renderizarFeedbackSync(tipo, titulo, pendencias = [], permitirDesfazer = false) {
        const box = document.getElementById('jr-sync-feedback');
        if (!box) return;

        box.replaceChildren();
        box.className = `jr-sync-feedback jr-sync-feedback--${tipo}`;

        const frag = document.createDocumentFragment();
        const header = document.createElement('div');
        header.className = 'jr-sync-feedback__header';

        const titleEl = document.createElement('div');
        titleEl.className = 'jr-sync-feedback__title';
        titleEl.textContent = titulo;
        header.appendChild(titleEl);

        if (permitirDesfazer && _snapshotPreSync) {
            const btnUndo = document.createElement('button');
            btnUndo.type = 'button';
            btnUndo.className = 'jr-sync-undo-btn';
            btnUndo.textContent = '↶ Desfazer';
            btnUndo.title = 'Restaurar os valores anteriores do formulário';
            btnUndo.addEventListener('click', _restaurarSnapshotPreSync);
            header.appendChild(btnUndo);
        }
        frag.appendChild(header);

        if (Array.isArray(pendencias) && pendencias.length > 0) {
            const ul = document.createElement('ul');
            pendencias.forEach(item => {
                const texto = typeof item === 'string' ? item : item?.texto;
                if (!texto) return;

                const li = document.createElement('li');
                const span = document.createElement('span');
                span.textContent = texto;
                li.appendChild(span);

                if (item && Number.isInteger(item.paginaAlvo) && typeof window.JurisRelatorioBridge?.irParaPaginaPdf === 'function') {
                    const chip = document.createElement('button');
                    chip.type = 'button';
                    chip.className = 'jr-sync-jump-chip';
                    chip.textContent = item.rotuloAcao || `Ir p/ pág. ${item.paginaAlvo}`;
                    chip.addEventListener('click', () => {
                        fecharModal();
                        window.JurisRelatorioBridge.irParaPaginaPdf(item.paginaAlvo);
                    });
                    li.appendChild(chip);
                }
                ul.appendChild(li);
            });
            frag.appendChild(ul);
        }

        box.appendChild(frag);
        box.hidden = false;
    }

    function _definirCampoMapeado(id, valor, destacar = true) {
        const el = document.getElementById(id);
        if (!el) return;

        if (valor === null || valor === undefined || valor === '') {
            if (el.tagName === 'SELECT') el.selectedIndex = 0;
            else el.value = '';
            return;
        }

        el.value = valor;
        if (destacar) {
            el.classList.remove('jr-field-synced');
            void el.offsetWidth;
            el.classList.add('jr-field-synced');
            setTimeout(() => el.classList.remove('jr-field-synced'), 1600);
        }
    }

    function _atualizarVisibilidadeSyncBar() {
        const syncBar = document.getElementById('jr-sync-bar');
        if (!syncBar) return;
        const modoAtual = document.getElementById('jr-relatorio-form')?.getAttribute('data-active-mode');
        const exibir = Boolean(_obterColetorModo(modoAtual));
        syncBar.style.display = exibir ? 'block' : 'none';

        const DESCRICOES_SYNC = {
            RO: 'Atualiza Magistrado, Vara, Sentença, Recurso Ordinário, Embargos e Contrarrazões.',
            ED: 'Atualiza Embargante, Embargos de Declaração, Acórdão Embargado e Contraditório.',
            AI: 'Atualiza Agravante, Agravo de Instrumento, Recurso Denegado, Despacho Denegatório, Contraminuta e Contrarrazões.'
        };
        const descEl = document.getElementById('jr-sync-bar-desc');
        if (descEl && exibir) {
            descEl.textContent = DESCRICOES_SYNC[modoAtual] || 'Atualiza automaticamente os campos mapeados a partir do PDF.';
        }
        if (!exibir) _limparFeedbackSync();
    }

    function _aplicarCamposRO(c) {
        // 1. Campos de cabeçalho e Sentença (sobrescrita determinística; campos manuais [B] e [E] permanecem intactos)
        _definirCampoMapeado('jr-magistrado', c.magistrado);
        _definirCampoMapeado('jr-vara', c.vara);
        _definirCampoMapeado('jr-sentenca', c.sentenca);

        // 2. Recurso Ordinário [F] e [F.1]
        _definirCampoMapeado('jr-recurso', c.recursoParte);
        _definirCampoMapeado('jr-recurso-fls', c.recursoFls);

        // 3. Selects condicionais [G] e [H] ANTES dos subcampos:
        //    Quando vai para '0', DOM.show(false) limpa os filhos (inclusive #jr-embargos-resultado).
        //    Quando permanece != '0', #jr-embargos-resultado (manual) é preservado.
        _definirCampoMapeado('jr-embargos', c.embargosParte ?? '0', c.embargosParte !== null);
        _definirCampoMapeado('jr-contrarrazoes', c.contrarrazoesParte ?? '0', c.contrarrazoesParte !== null);
        processarCondicionais();

        if (c.embargosParte && c.embargosParte !== '0') {
            _definirCampoMapeado('jr-embargos-fls', c.embargosFls);
            _definirCampoMapeado('jr-embargos-sentenca', c.embargosSentenca);
        }
        if (c.contrarrazoesParte && c.contrarrazoesParte !== '0') {
            _definirCampoMapeado('jr-contrarrazoes-fls', c.contrarrazoesFls);
        }
    }

    function _aplicarCamposED(c) {
        // 1. Embargante [A], Embargos [A.1] e Acórdão Embargado [B] (campo manual [C] Vícios Alegados permanece intacto)
        _definirCampoMapeado('jr-ed-embargante', c.embargante);
        _definirCampoMapeado('jr-ed-fls', c.embargosFls);
        _definirCampoMapeado('jr-ed-acordao', c.acordaoFls);

        // 2. Select condicional [D] Contraditório ANTES dos subcampos [D.1] e [D.2]
        _definirCampoMapeado('jr-ed-contraditorio', c.contraditorioStatus ?? '0', c.contraditorioStatus !== null);
        processarCondicionais();

        if (c.contraditorioStatus && c.contraditorioStatus !== '0') {
            _definirCampoMapeado('jr-ed-despacho-fls', c.despachoFls);
            if (c.contraditorioStatus === '1') {
                _definirCampoMapeado('jr-ed-manifestacao-fls', c.manifestacaoFls);
            }
        }
    }

    function _aplicarCamposAI(c) {
        // 1. Agravante [A], Agravo(s) [A.1], Recurso Denegado [B] e Despacho Denegatório [C]
        _definirCampoMapeado('jr-ai-agravante', c.agravante);
        _definirCampoMapeado('jr-ai-fls', c.agravoFls);
        _definirCampoMapeado('jr-ai-recurso', c.recursoDenegado);
        _definirCampoMapeado('jr-ai-despacho', c.despachoDenegatorio);

        // 2. Selects condicionais [D] Contraminuta e [E] Contrarrazões ANTES dos subcampos [D.1] e [E.1]
        _definirCampoMapeado('jr-ai-contraminuta', c.contraminutaParte ?? '0', c.contraminutaParte !== null);
        _definirCampoMapeado('jr-ai-contrarraz', c.contrarrazoesParte ?? '0', c.contrarrazoesParte !== null);
        processarCondicionais();

        if (c.contraminutaParte && c.contraminutaParte !== '0') {
            _definirCampoMapeado('jr-ai-contraminuta-fls', c.contraminutaFls);
        }
        if (c.contrarrazoesParte && c.contrarrazoesParte !== '0') {
            _definirCampoMapeado('jr-ai-contrarraz-fls', c.contrarrazoesFls);
        }
    }

    async function sincronizarComPecasGerais() {
        const modoAtual = document.getElementById('jr-relatorio-form')?.getAttribute('data-active-mode');
        const coletor = _obterColetorModo(modoAtual);
        if (_sincronizando || !coletor) return;

        const btn = document.getElementById('jr-btn-sincronizar-pecas');
        const btnText = btn?.querySelector('.jr-btn-sync__text');
        _sincronizando = true;

        if (btn) {
            btn.disabled = true;
            btn.classList.add('is-loading');
        }
        if (btnText) btnText.textContent = 'Analisando PDF...';

        try {
            const res = await coletor();
            if (!res || !res.ok) {
                const avisos = res?.pendencias || [{ texto: 'Não foi possível coletar os dados do processo.' }];
                _renderizarFeedbackSync('error', 'Não foi possível sincronizar:', avisos, false);
                if (typeof window.exibirToast === 'function') {
                    window.exibirToast(typeof avisos[0] === 'string' ? avisos[0] : avisos[0].texto, 'aviso');
                }
                return;
            }

            // Captura snapshot antes da sobrescrita determinística dos campos mapeados (permite 1-click Undo)
            _snapshotPreSync = _capturarSnapshotFormulario();

            const c = res.campos || {};
            if (modoAtual === 'ED') _aplicarCamposED(c);
            else if (modoAtual === 'AI') _aplicarCamposAI(c);
            else if (modoAtual === 'RO') _aplicarCamposRO(c);

            generatePreview();
            salvarDados();

            const temPendencias = Array.isArray(res.pendencias) && res.pendencias.length > 0;
            const qtdAtualizados = res.resumoPreenchidos?.length || 0;
            const resumoTxt = qtdAtualizados > 0
                ? `Campos sincronizados (${res.resumoPreenchidos.join(', ')}).`
                : 'Nenhum campo mapeado pôde ser preenchido automaticamente.';

            _renderizarFeedbackSync(
                temPendencias ? 'warning' : 'success',
                temPendencias ? `${resumoTxt} Pendências:` : resumoTxt,
                res.pendencias,
                true
            );

            if (typeof window.exibirToast === 'function') {
                window.exibirToast(
                    temPendencias ? 'Relatório atualizado com pendências — verifique os avisos.' : 'Juris Relatório atualizado com sucesso!',
                    temPendencias ? 'info' : 'sucesso'
                );
            }
        } catch (err) {
            console.error('[JurisRelatorio] Erro ao sincronizar com Peças Gerais:', err);
            _renderizarFeedbackSync('error', 'Erro ao ler dados do PDF.', [{ texto: 'Verifique se o PDF está íntegro e tente novamente.' }], false);
            if (typeof window.exibirToast === 'function') window.exibirToast('Erro ao sincronizar dados do processo.', 'erro');
        } finally {
            _sincronizando = false;
            if (btn) {
                btn.disabled = false;
                btn.classList.remove('is-loading');
            }
            if (btnText) btnText.textContent = 'Atualizar com Peças Gerais';
        }
    }

    function initEvents() {
        if (isInitialized) return;

        const form = document.getElementById('jr-relatorio-form');
        if (!form) return;

        // Delegação de Eventos
        form.addEventListener('change', (e) => {
            if (e.target.name === 'jr_tipo') mudarModo();
            if (e.target.classList.contains('trigger-conditional')) processarCondicionais();
        });

        form.addEventListener('input', generatePreview);
        
        document.getElementById('backdrop-juris-relatorio').addEventListener('click', fecharModal);
        document.getElementById('jr-btn-fechar').addEventListener('click', fecharModal);
        document.getElementById('jr-btn-limpar')?.addEventListener('click', limparFormulario);
        document.getElementById('jr-btn-copiar').addEventListener('click', copiarTexto);
        document.getElementById('jr-btn-sincronizar-pecas')?.addEventListener('click', sincronizarComPecasGerais);

        isInitialized = true;
    }

    function blindarOpcoesPorModulo() {
        const moduloDOM = getCurrentModule(); 
        const moduloAtivo = CONFIG.modulosPermitidos[moduloDOM] ? moduloDOM : 'ro';
        const permitidos = CONFIG.modulosPermitidos[moduloAtivo];

        document.querySelectorAll('input[name="jr_tipo"]').forEach(radio => {
            const label = radio.closest('label');
            if (permitidos.includes(radio.value)) {
                radio.disabled = false;
                label.classList.remove('disabled-option');
            } else {
                radio.disabled = true; // Impede navegação indevida por teclado
                label.classList.add('disabled-option');
            }
        });
        return permitidos[0]; 
    }

    function mudarModo() {
        const form = document.getElementById('jr-relatorio-form');
        const modoSelecionado = document.querySelector('input[name="jr_tipo"]:checked')?.value || 'RO';
        
        form.setAttribute('data-active-mode', modoSelecionado);

        if (modoSelecionado === 'RO' || modoSelecionado === 'AP') {
            const attrSuffix = modoSelecionado.toLowerCase();
            document.querySelectorAll('.dyn-label, .dyn-opt').forEach(el => {
                const text = el.getAttribute(`data-text-${attrSuffix}`);
                if (text) el.textContent = text;
            });
        }

        processarCondicionais();
        _atualizarVisibilidadeSyncBar();
    }

    function processarCondicionais() {
        const modo = document.getElementById('jr-relatorio-form').getAttribute('data-active-mode');
        if (CONFIG.modos[modo]) {
            CONFIG.modos[modo].avaliarCondicionais();
        }
        generatePreview();
    }

    function generatePreview() {
        const modo = document.getElementById('jr-relatorio-form').getAttribute('data-active-mode');
        let output = '';
        if (CONFIG.modos[modo]) {
            output = CONFIG.modos[modo].gerarTexto();
        }
        document.getElementById('jr-preview-text').value = output;
    }

    function salvarDados() {
        try {
            const formInputs = document.querySelectorAll('#jr-relatorio-form input:not(:disabled), #jr-relatorio-form select:not(:disabled)');
            const data = {};
            formInputs.forEach(el => {
                if (el.type === 'radio') {
                    if (el.checked) data[el.name] = el.value;
                } else if (el.id) {
                    data[el.id] = el.value;
                }
            });
            const chave = getNamespaceKey();
            localStorage.setItem(chave, JSON.stringify(data));
            _registrarUsoChaveDraft(chave);
        } catch (e) {
            console.warn("Juris Relatório: Erro ao salvar rascunho.", e);
        }
    }

    function carregarDados() {
        const defaultModo = blindarOpcoesPorModulo();
        const moduloAtivo = getCurrentModule();
        
        try {
            const draft = JSON.parse(localStorage.getItem(getNamespaceKey()));
            let tipoDesejado = defaultModo;
            
            if (draft) {
                const legacyMap = { 'jr-is-ro': 'RO', 'jr-is-ap': 'AP' };
                const savedType = legacyMap[draft['jr_tipo']] || draft['jr_tipo'];

                if (CONFIG.modulosPermitidos[moduloAtivo]?.includes(savedType)) {
                    tipoDesejado = savedType;
                }
            }

            const radio = document.querySelector(`input[name="jr_tipo"][value="${tipoDesejado}"]`);
            if (radio) radio.checked = true;
            mudarModo(); 

            // Hidratação de valores
            if (draft) {
                Object.keys(draft).forEach(id => {
                    if (id === 'jr_tipo') return;
                    const el = document.getElementById(id);
                    if (el) el.value = draft[id];
                });
            }
            
            // Reavalia a UI após a injeção dos dados
            processarCondicionais();

        } catch (e) {
            console.warn("Juris Relatório: Erro ao carregar rascunho.", e);
            mudarModo();
        }
    }

    function abrirModal() {
        initEvents();
        _snapshotPreSync = null;
        _limparFeedbackSync();
        document.getElementById('jr-relatorio-form')?.reset();
        document.getElementById('backdrop-juris-relatorio').classList.add('active');
        document.getElementById('modal-juris-relatorio').style.display = 'block';
        carregarDados();
    }

    function fecharModal() {
        salvarDados();
        document.getElementById('backdrop-juris-relatorio').classList.remove('active');
        document.getElementById('modal-juris-relatorio').style.display = 'none';
    }

    function limparFormulario() {
        if(!confirm('Deseja descartar o rascunho atual e limpar todos os campos?')) return;
        
        const form = document.getElementById('jr-relatorio-form');
        if (!form) return;
        
        _snapshotPreSync = null;
        _limparFeedbackSync();

        // Purga os dados salvos em memória
        localStorage.removeItem(getNamespaceKey());
        
        // Reset nativo e performático (limpa inputs, selects, textareas)
        form.reset();
        
        // Reidratação de Estado: Força o rádio correto baseado no módulo atual da página
        const defaultModo = blindarOpcoesPorModulo();
        const radio = document.querySelector(`input[name="jr_tipo"][value="${defaultModo}"]`);
        if (radio) radio.checked = true;
        
        // Sincroniza a interface (condicionais e preview) com o novo DOM vazio
        mudarModo(); 
        
        if (typeof window.exibirToast === 'function') window.exibirToast('Formulário limpo e reiniciado!', 'sucesso');
    }

    async function copiarTexto() {
        const text = document.getElementById("jr-preview-text").value;
        try {
            await navigator.clipboard.writeText(text);
            if (typeof window.exibirToast === 'function') window.exibirToast('Relatório copiado!', 'sucesso');
            else alert('Relatório copiado com sucesso!');
        } catch (err) { alert('Erro ao copiar relatório.'); }
    }

    return { abrirModal, fecharModal, mudarModo, copiarTexto };
})();
/* ================================================
   backup-manager.js — v2.1
   Gerenciador de Sessão e Integridade de Backup

   Padrão de módulo IIFE: estado privado inacessível
   externamente; app.js consome apenas window.BackupManager.*
   DEVE ser carregado ANTES de app.js no HTML.
   ================================================ */
window.BackupManager = (function () {
    'use strict';

    /* ── Estado Privado ──────────────────────────────── */
    let _processoId       = null;   // Nome-base canônico do arquivo (sem extensão, minúsculas)
    let _pdfHash          = null;   // Hash SHA-256 hex do binário do PDF (o "cadeado")
    let _fileHandle          = null;   // FileSystemFileHandle do .json de backup ativo
    let _backupPossuiTarjas  = false;  // Flag privada para segurança fail-closed (LGPD)
    let _gravandoAgora    = false;  // Mutex da fila coalescente de escrita (previne concorrência no createWritable)
    let _payloadPendente  = null;   // Último snapshot JSON aguardando gravação (coalescing)
    let _waitersPendentes = [];     // Resolvers/rejectors das chamadas coalescidas
    let _sessaoSeq        = 0;      // Token monotônico de sessão para abortar gravações obsoletas

    /* ── Utilitários Privados ────────────────────────── */

    /**
     * Calcula o hash SHA-256 de um ArrayBuffer.
     * Usa SubtleCrypto (API nativa do Chromium — sem dependências externas).
     * Não detacha nem consome o buffer; pode ser reusado após a chamada.
     * @param {ArrayBuffer} buffer
     * @returns {Promise<string>} Hash em hexadecimal (64 caracteres)
     */
    async function _calcularHash(buffer) {
        const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
        return Array.from(new Uint8Array(hashBuffer))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');
    }

    /**
     * Extrai o identificador canônico do processo a partir do nome do arquivo.
     * Remove a extensão e normaliza para minúsculas, eliminando falsos-negativos
     * causados por variações de casing entre sistemas operacionais.
     *
     * Exemplos:
     *   "Processo_0001597-85.2024.5.23.0005.pdf" → "processo_0001597-85.2024.5.23.0005"
     *   "Processo_0001597-85.2024.5.23.0005.json" → "processo_0001597-85.2024.5.23.0005"
     *
     * @param {string} nomeArquivo
     * @returns {string}
     */
    function _extrairId(nomeArquivo) {
        return nomeArquivo.replace(/\.[^/.]+$/, '').toLowerCase();
    }

    /**
     * Serializa o payload completo do backup (metadata + dados).
     * @param {Array} topicos  Array topicos[] do estado global de app.js
     * @returns {string} JSON formatado com 2 espaços de indentação
     */
    function _empacotar(topicos) {
        const possuiAudio = topicos.some(t =>
            t.anotacoes.some(a =>
                a.tipo === 'audio' ||
                (a.itensCorrelacionados && a.itensCorrelacionados.some(ic => ic.tipo === 'audio'))
            )
        );
        const atalhosCapturados = window.ShortcutManager ? window.ShortcutManager.getState() : null;
        return JSON.stringify({
            metadata: {
                processoId:              _processoId,
                pdfHash:                 _pdfHash,
                possuiAudio:             possuiAudio,
                balancaHtml:             window.BalancaManager ? window.BalancaManager.getHtmlState() : null,
                versaoApp:               '8.0', // Anonimização por Tarja Preta (LGPD)
                ultimaAtualizacao:       Date.now(),
                atalhosPdf:              atalhosCapturados,
                tarefas:                 window.TaskManager ? window.TaskManager.getTarefasState() : [],
                marcosExtracaoGerais:    window.GeneralPinsManager ? window.GeneralPinsManager.getMarcos() : [],
                pecasGeraisAutoVincular: window.GeneralPinsManager ? window.GeneralPinsManager.getAutoVincular() : [],
                sumarioPecas:            window.PecaContextManager ? window.PecaContextManager.getState() : null,
                favoritosDocumentos:     window.FavoritosPanelManager ? window.FavoritosPanelManager.getState() : [],
                desenhosPdf:             window.PdfDrawingManager ? window.PdfDrawingManager.getState() : null,
                desenhosAnotacoes:       window.PdfDrawingManager && typeof window.PdfDrawingManager.getNotesState === 'function'
                                             ? window.PdfDrawingManager.getNotesState()
                                             : null,
                anonimizacoesPdf:        window.RedactionManager ? window.RedactionManager.getState() : null
            },
            dados: topicos
        }, null, 2);
    }

    /**
     * Parser retrocompatível: suporta o formato legado v1.0 (array puro)
     * e o formato atual v2.x (objeto com metadata + dados).
     * Garante que backups criados antes desta versão continuem funcionando.
     * Lança um erro descritivo se o conteúdo não for reconhecido.
     *
     * @param {string} textoJson  Conteúdo bruto do arquivo .json
     * @returns {{ metadata: object, dados: Array }}
     */
    function _gerarUUID() {
        return 'id-' + Math.random().toString(36).substr(2, 9) + '-' + Date.now().toString(36);
    }

    function _desempacotar(textoJson) {
        const obj = JSON.parse(textoJson); // SyntaxError se JSON inválido
        let pacote = obj;
        
        // Formato legado v1.0: array puro de tópicos (sem metadata)
        if (Array.isArray(obj)) {
            pacote = {
                metadata: { processoId: null, pdfHash: null, versaoApp: '1.0' },
                dados:    obj
            };
        } else if (!obj || typeof obj !== 'object' || !Array.isArray(obj.dados)) {
            throw new Error('Estrutura de backup não reconhecida.');
        }

        // MUDANÇA ARQUITETURAL: Migração Silenciosa de Nós de Ideia (v3.0)
        if (pacote.metadata.versaoApp !== '3.0') {
            pacote.dados.forEach(topico => {
                topico.anotacoes.forEach(anotacao => {
                    // 1. Inicializa a mochila dos filhos
                    if (anotacao.itensCorrelacionados) {
                        anotacao.itensCorrelacionados.forEach(item => {
                            if (!item.subAnotacoes) item.subAnotacoes = [];
                        });
                    }
                    
                    // 2. Realoca os nós perdidos no mestre
                    if (anotacao.subAnotacoes && anotacao.subAnotacoes.length > 0) {
                        const nosDoMestre = [];
                        anotacao.subAnotacoes.forEach(sub => {
                            if (sub.sourceRef !== undefined && sub.sourceRef !== 'main') {
                                const cIdx = parseInt(sub.sourceRef, 10);
                                if (!isNaN(cIdx) && anotacao.itensCorrelacionados && anotacao.itensCorrelacionados[cIdx]) {
                                    delete sub.sourceRef; 
                                    anotacao.itensCorrelacionados[cIdx].subAnotacoes.push(sub);
                                } else {
                                    nosDoMestre.push(sub); // Fallback caso filho não exista
                                }
                            } else {
                                delete sub.sourceRef;
                                nosDoMestre.push(sub);
                            }
                        });
                        anotacao.subAnotacoes = nosDoMestre;
                    }
                });
            });
        }
        
        // MUDANÇA ARQUITETURAL: Normalização de UUIDs (v4.0 Keyed Morphing)
        // Garante que todo dado legado ganhe uma chave única persistente.
        pacote.dados.forEach(topico => {
            if (!topico.uuid) topico.uuid = _gerarUUID();

            if (Array.isArray(topico.anotacoes)) {
                topico.anotacoes.forEach(anotacao => {
                    if (!anotacao.uuid) anotacao.uuid = _gerarUUID();

                    if (anotacao.itensCorrelacionados) {
                        anotacao.itensCorrelacionados.forEach(item => {
                            if (!item.uuid) item.uuid = _gerarUUID();
                            if (item.subAnotacoes) item.subAnotacoes.forEach(sub => { if (!sub.uuid) sub.uuid = _gerarUUID(); });
                        });
                    }
                    if (anotacao.subAnotacoes) {
                        anotacao.subAnotacoes.forEach(sub => { if (!sub.uuid) sub.uuid = _gerarUUID(); });
                    }
                });
            }

            if (Array.isArray(topico.diretrizesGlobais)) {
                topico.diretrizesGlobais.forEach(sub => { if (sub && !sub.uuid) sub.uuid = _gerarUUID(); });
            }

            if (topico.diretrizesPorObice && typeof topico.diretrizesPorObice === 'object') {
                Object.values(topico.diretrizesPorObice).forEach(lista => {
                    if (Array.isArray(lista)) {
                        lista.forEach(sub => { if (sub && !sub.uuid) sub.uuid = _gerarUUID(); });
                    }
                });
            }

            if (topico.diretrizesPorTese && typeof topico.diretrizesPorTese === 'object') {
                Object.values(topico.diretrizesPorTese).forEach(lista => {
                    if (Array.isArray(lista)) {
                        lista.forEach(sub => { if (sub && !sub.uuid) sub.uuid = _gerarUUID(); });
                    }
                });
            }
        });
        
        // MUDANÇA ARQUITETURAL: Migração de Razões Recursais e Fundamentos para o Topo (v5.0/6.0)
        // Em backups modernos (>= v7.0 / JN-5.0), preserva nós com intencao === 'veredito' (conclusão vinculante / PangeaGAB)
        const _versaoBackupNum = parseFloat(String(pacote.metadata?.versaoApp || '0'));
        const _migrarVereditoLegado = !Number.isFinite(_versaoBackupNum) || _versaoBackupNum < 7.0;

        pacote.dados.forEach(topico => {
            // Inicializa propriedades se não existirem
            if (topico.alegacoes === undefined) topico.alegacoes = '';
            if (topico.fundamentos === undefined) topico.fundamentos = '';

            let extraiuAlegacoes = [];
            let extraiuFundamentos = [];

            // Função auxiliar para varrer e extirpar nós antigos
            const limparNosLegados = (listaNos) => {
                if (!listaNos) return listaNos;
                return listaNos.filter(sub => {
                    if (sub.intencao === 'alegacao') {
                        extraiuAlegacoes.push(sub.texto);
                        return false; // Remove do array original
                    }
                    if (sub.intencao === 'fundamento_sentenca') {
                        extraiuFundamentos.push(sub.texto);
                        return false; // Remove do array original
                    }
                    // Migração legada (pré-v7.0): promove veredito antigo para o topo sem apagar vereditos JN-5.0
                    if (sub.intencao === 'veredito' && _migrarVereditoLegado) {
                        if (!topico.veredito) topico.veredito = sub.texto;
                        return false;
                    }
                    return true; // Mantém as outras intenções
                });
            };

            topico.anotacoes.forEach(anotacao => {
                anotacao.subAnotacoes = limparNosLegados(anotacao.subAnotacoes);
                if (anotacao.itensCorrelacionados) {
                    anotacao.itensCorrelacionados.forEach(item => {
                        item.subAnotacoes = limparNosLegados(item.subAnotacoes);
                    });
                }
            });

            // Se encontrou dados legados, promove para as propriedades de topo
            if (extraiuAlegacoes.length > 0 && !topico.alegacoes) {
                topico.alegacoes = extraiuAlegacoes.join('\n\n');
            }
            if (extraiuFundamentos.length > 0 && !topico.fundamentos) {
                topico.fundamentos = extraiuFundamentos.join('\n\n');
            }
        });

        // MUDANÇA ARQUITETURAL: Higienização de Chaves de Óbice/Tese e Teses Fantasmas (v7.4 - AI)
        pacote.dados.forEach(topico => {
            if (Array.isArray(topico.anotacoes)) {
                topico.anotacoes.forEach(an => {
                    if (an && typeof an.tese === 'string') {
                        const teseLimpa = an.tese.trim();
                        if (teseLimpa === '') delete an.tese;
                        else an.tese = teseLimpa;
                    }
                    if (Array.isArray(an.itensCorrelacionados)) {
                        an.itensCorrelacionados.forEach(corr => {
                            if (corr) {
                                delete corr.tese;
                                delete corr.teseClassificacao;
                            }
                        });
                    }
                });
            }
            if (!topico.diretrizesPorObice && topico.diretrizesPorTese && typeof topico.diretrizesPorTese === 'object') {
                topico.diretrizesPorObice = topico.diretrizesPorTese;
                delete topico.diretrizesPorTese;
            }
            if (topico.diretrizesPorObice && typeof topico.diretrizesPorObice === 'object') {
                const mapaLimpo = {};
                for (const [k, nos] of Object.entries(topico.diretrizesPorObice)) {
                    if (!Array.isArray(nos) || nos.length === 0) continue;
                    const chaveLimpa = k.trim() || 'Óbice Não Nomeado';
                    if (!mapaLimpo[chaveLimpa]) mapaLimpo[chaveLimpa] = [];
                    mapaLimpo[chaveLimpa].push(...nos);
                }
                topico.diretrizesPorObice = mapaLimpo;
            }
            if (!Array.isArray(topico.vinculosGerais)) {
                topico.vinculosGerais = [];
            }
        });

        return pacote;
    }

    /* ── API Pública ─────────────────────────────────── */

    /**
     * Registra uma nova sessão a partir do PDF selecionado.
     * Calcula o hash SHA-256 do binário — este hash é o "cadeado" que
     * será gravado no JSON e verificado em toda retomada futura.
     *
     * @param {string}      nomeArquivo  Nome original do arquivo (ex: "Processo_0001.pdf")
     * @param {ArrayBuffer} arrayBuffer  Binário completo do PDF (do FileReader)
     */
    async function iniciarSessao(nomeArquivo, arrayBuffer) {
        _sessaoSeq += 1;
        _payloadPendente = null;
        _liberarWaitersPendentes();
        _processoId         = _extrairId(nomeArquivo);
        _pdfHash            = await _calcularHash(arrayBuffer);
        _fileHandle         = null; // Preenchido por setFileHandle() após showSaveFilePicker()
        _backupPossuiTarjas = false;
        if (window.RedactionManager) window.RedactionManager.reset();
    }

    /**
     * Lê, valida e desempacota um arquivo de backup JSON.
     * Popula _processoId e _pdfHash a partir do metadata encontrado.
     * Lança um erro (para a UI tratar) se o arquivo não for um backup válido.
     *
     * @param {FileSystemFileHandle} handle  Handle obtido por showOpenFilePicker()
     * @returns {Promise<{ metadata: object, dados: Array }>}
     */
    async function carregarJson(handle) {
        const arquivo = await handle.getFile();
        const texto   = await arquivo.text();
        const pacote  = _desempacotar(texto); // Lança erro se estrutura inválida

        // Restaura metadados no estado privado e invalida eventuais gravações da sessão anterior
        _sessaoSeq += 1;
        _payloadPendente = null;
        _liberarWaitersPendentes();
        _processoId  = pacote.metadata.processoId;
        _pdfHash     = pacote.metadata.pdfHash;
        _fileHandle  = handle;

        if (window.ShortcutManager) {
            if (pacote.metadata.atalhosPdf) {
                window.ShortcutManager.setState(pacote.metadata.atalhosPdf);
            } else {
                window.ShortcutManager.reset();
            }
        }

        if (window.FavoritosPanelManager) {
            const atalhos = pacote.metadata.atalhosPdf;
            const favoritosLegados = atalhos
                ? [
                    { raw: atalhos.fav1, defaultLabel: 'Favorito 1' },
                    { raw: atalhos.fav2, defaultLabel: 'Favorito 2' },
                    { raw: atalhos.fav3, defaultLabel: 'Favorito 3' },
                    { raw: atalhos.favorito, defaultLabel: 'Favorito' }
                ].filter(entry => entry.raw !== null && entry.raw !== undefined)
                : [];
            window.FavoritosPanelManager.setState(pacote.metadata.favoritosDocumentos, favoritosLegados);
        }
        
        if (window.BalancaManager) {
            window.BalancaManager.restoreHtmlState(pacote.metadata.balancaHtml || null);
        }

        // Restaura as tarefas na interface (Lida com backups legados via fallback para [])
        if (window.TaskManager) {
            window.TaskManager.setTarefasState(pacote.metadata.tarefas || []);
        }

        // Restaura o repositório de Peças Gerais e regras de auto-vínculo (retrocompatível com backups anteriores)
        if (window.GeneralPinsManager) {
            window.GeneralPinsManager.setMarcos(pacote.metadata.marcosExtracaoGerais || []);
            window.GeneralPinsManager.setAutoVincular(pacote.metadata.pecasGeraisAutoVincular || []);
        }

        // Restaura sumário e intervalos de peças (v7.6; null em backups legados)
        if (window.PecaContextManager) {
            window.PecaContextManager.setState(pacote.metadata.sumarioPecas || null);
        }

        // Restaura desenhos livres sobre o PDF e sobre as Anotações (v7.9; retrocompatível com backups anteriores)
        if (window.PdfDrawingManager) {
            window.PdfDrawingManager.setState(
                pacote.metadata.desenhosPdf || null,
                pacote.metadata.desenhosAnotacoes || null
            );
        }

        // Restaura tarjas de anonimização LGPD (v8.0) e registra flag fail-closed
        const tarjasBackup = pacote.metadata.anonimizacoesPdf || null;
        _backupPossuiTarjas = Boolean(
            tarjasBackup && Array.isArray(tarjasBackup.itens) && tarjasBackup.itens.length > 0
        );
        if (window.RedactionManager) {
            window.RedactionManager.setState(tarjasBackup);
        }

        return pacote;
    }

    /**
     * Valida se o PDF apresentado corresponde ao hash registrado no backup.
     * Se não há hash gravado (backup legado v1.0), aceita qualquer PDF
     * em modo de confiança — o UI deve informar o usuário desta diferença.
     *
     * @param {ArrayBuffer} arrayBuffer  Binário do PDF a validar
     * @returns {Promise<boolean>}
     */
    async function validarPdf(arrayBuffer) {
        if (!_pdfHash) {
            // Backup legado: hash não registrado — modo de confiança
            return true;
        }
        const hashCalculado = await _calcularHash(arrayBuffer);
        return hashCalculado === _pdfHash;
    }

    function _liberarWaitersPendentes() {
        if (_waitersPendentes.length === 0) return;
        const pendentes = _waitersPendentes;
        _waitersPendentes = [];
        pendentes.forEach(w => w.resolve());
    }

    async function _gravarNoDisco(handle, jsonString) {
        const writable = await handle.createWritable();
        try {
            await writable.write(jsonString);
            await writable.close();
        } catch (err) {
            try { await writable.abort(); } catch (_) {}
            throw err;
        }
    }

    /**
     * Serializa topicos[] sincronamente e grava no arquivo de backup ativo
     * através de uma fila coalescente (evita concorrência em createWritable()).
     * Silencioso em caso de sucesso; lança erro para a UI tratar falhas.
     *
     * @param {Array} topicos  Array topicos[] do estado global de app.js
     */
    async function salvar(topicos) {
        if (!_fileHandle) {
            console.warn('BackupManager.salvar(): nenhum arquivo de backup ativo.');
            return;
        }

        // Snapshot síncrono antes do await: imune a mutações/reset posteriores
        const payload = {
            json: _empacotar(topicos),
            handle: _fileHandle,
            sessao: _sessaoSeq
        };

        if (_gravandoAgora) {
            _payloadPendente = payload;
            return new Promise((resolve, reject) => {
                _waitersPendentes.push({ resolve, reject });
            });
        }

        _gravandoAgora = true;
        let erroChamadaInicial = null;
        let ehPrimeira = true;
        let atual = payload;
        let waitersAtuais = [];

        try {
            while (atual) {
                let erroAtual = null;
                if (atual.sessao === _sessaoSeq && atual.handle) {
                    try {
                        await _gravarNoDisco(atual.handle, atual.json);
                    } catch (err) {
                        erroAtual = err;
                    }
                }

                if (ehPrimeira) {
                    erroChamadaInicial = erroAtual;
                    ehPrimeira = false;
                } else {
                    waitersAtuais.forEach(w => (erroAtual ? w.reject(erroAtual) : w.resolve()));
                }

                if (_payloadPendente && _payloadPendente.sessao === _sessaoSeq && _payloadPendente.handle === _fileHandle) {
                    atual = _payloadPendente;
                    _payloadPendente = null;
                    waitersAtuais = _waitersPendentes;
                    _waitersPendentes = [];
                } else {
                    _payloadPendente = null;
                    _liberarWaitersPendentes();
                    atual = null;
                }
            }
        } finally {
            _gravandoAgora = false;
            _payloadPendente = null;
            _liberarWaitersPendentes();
        }

        if (erroChamadaInicial) throw erroChamadaInicial;
    }

    /**
     * Encerra a sessão, zerando completamente o estado privado.
     * Chamado por encerrarSessao() e novoProcesso() em app.js.
     */
    function encerrar() {
        _sessaoSeq += 1;
        _payloadPendente = null;
        _liberarWaitersPendentes();
        _processoId         = null;
        _pdfHash            = null;
        _fileHandle         = null;
        _backupPossuiTarjas = false;
        if (window.RedactionManager) window.RedactionManager.reset();
    }

    /* ── Getters e Setter ────────────────────────────── */
    function getProcessoId()       { return _processoId; }
    function getPdfHash()          { return _pdfHash; }
    function isAtivo()             { return _fileHandle !== null; }

    /**
     * Registra o FileSystemFileHandle obtido por showSaveFilePicker().
     * Separado de iniciarSessao() pois o diálogo pode ser cancelado pelo usuário.
     * @param {FileSystemFileHandle} handle
     */
    function setFileHandle(handle) { _fileHandle = handle; }

    /* ── Exportação da API ───────────────────────────── */
    return {
        iniciarSessao,
        carregarJson,
        validarPdf,
        salvar,
        encerrar,
        getProcessoId,
        getPdfHash,
        isAtivo,
        setFileHandle,
        hasBackupRedactions: () => _backupPossuiTarjas
    };
})();

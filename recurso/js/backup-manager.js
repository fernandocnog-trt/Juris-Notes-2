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
    let _sessaoSeq        = 0;      // Token monotônico de isolamento entre sessões
    let _gravandoAgora    = false;  // Flag de serialização da fila de escrita
    let _topicosPendentes = null;   // Último estado coalescido aguardando gravação
    let _sessaoPendente   = null;   // Sessão dona do snapshot pendente
    let _promessaProxima  = null;
    let _resolverProxima  = null;
    let _rejeitarProxima  = null;

    function _limparFilaPendente() {
        _topicosPendentes = null;
        _sessaoPendente   = null;
        if (_resolverProxima) {
            const resolver = _resolverProxima;
            _promessaProxima = null;
            _resolverProxima = null;
            _rejeitarProxima = null;
            resolver();
        }
    }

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
                classeRecursal:          window.getClasseRecursal ? window.getClasseRecursal() : 'ro',
                classeRecursalOrigem:    window.getClasseRecursalOrigem ? window.getClasseRecursalOrigem() : 'auto',
                possuiAudio:             possuiAudio,
                balancaHtml:             window.BalancaManager ? window.BalancaManager.getHtmlState() : null,
                versaoApp:               '7.8', // Anonimização por Tarja Preta (LGPD)
                ultimaAtualizacao:       Date.now(),
                atalhosPdf:              atalhosCapturados,
                contrato:                window.ContratoManager ? window.ContratoManager.getDados() : null,
                contratoConfronto:       window.ContratoManager && typeof window.ContratoManager.getConfronto === 'function'
                                             ? window.ContratoManager.getConfronto()
                                             : null,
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

            if (topico.diretrizesPorTese && typeof topico.diretrizesPorTese === 'object') {
                Object.values(topico.diretrizesPorTese).forEach(lista => {
                    if (Array.isArray(lista)) {
                        lista.forEach(sub => { if (sub && !sub.uuid) sub.uuid = _gerarUUID(); });
                    }
                });
            }
        });
        
        // MUDANÇA ARQUITETURAL: Migração de Razões Recursais e Fundamentos para o Topo (v5.0/6.0) e Normalização de Diretrizes (v7.0)
        pacote.dados.forEach(topico => {
            // Inicializa propriedades se não existirem
            if (topico.alegacoes === undefined) topico.alegacoes = '';
            if (topico.fundamentos === undefined) topico.fundamentos = '';
            if (topico.diretrizesGlobais === undefined) topico.diretrizesGlobais = [];
            if (topico.diretrizesPorTese === undefined) topico.diretrizesPorTese = {};

            let extraiuAlegacoes = [];
            let extraiuFundamentos = [];

            // Função auxiliar para varrer e extirpar nós antigos
            const limparNosLegados = (listaNos) => {
                if (!listaNos) return listaNos;
                return listaNos.filter(sub => {
                    if (!sub.uuid) sub.uuid = _gerarUUID(); // Garante UUID (Keyed Morphing)

                    if (sub.intencao === 'alegacao') {
                        extraiuAlegacoes.push(sub.texto);
                        return false; // Remove do array original
                    }
                    if (sub.intencao === 'fundamento_sentenca') {
                        extraiuFundamentos.push(sub.texto);
                        return false; // Remove do array original
                    }
                    // NORMALIZAÇÃO: Move intenções globais para o Root do Tópico
                    if (['fundamentacao', 'preliminar', 'veredito'].includes(sub.intencao)) {
                        topico.diretrizesGlobais.push(sub);
                        return false; // Remove do array original local
                    }
                    return true; // Mantém as outras intenções na prova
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

        // MUDANÇA ARQUITETURAL: Saneamento de Checkpoints de Volume (v7.3 Auto-Healing)
        // Resgata itensCorrelacionados ou subAnotacoes que tenham sido anexados acidentalmente
        // a um objeto checkpoint_entrada/checkpoint_saida devido ao deslocamento de índice nos Volumes II+.
        pacote.dados.forEach(topico => {
            if (!Array.isArray(topico.anotacoes)) return;

            const EhChk = (a) => !!(a && typeof a.tipo === 'string' && a.tipo.startsWith('checkpoint'));
            const orfaosCorrelacionados = [];
            const orfaosSubAnotacoes = [];

            topico.anotacoes.forEach(anotacao => {
                if (EhChk(anotacao)) {
                    if (Array.isArray(anotacao.itensCorrelacionados) && anotacao.itensCorrelacionados.length > 0) {
                        orfaosCorrelacionados.push(...anotacao.itensCorrelacionados.splice(0, anotacao.itensCorrelacionados.length));
                    }
                    if (Array.isArray(anotacao.subAnotacoes) && anotacao.subAnotacoes.length > 0) {
                        orfaosSubAnotacoes.push(...anotacao.subAnotacoes.splice(0, anotacao.subAnotacoes.length));
                    }
                }
            });

            if (orfaosCorrelacionados.length > 0 || orfaosSubAnotacoes.length > 0) {
                let primeiroCardValido = topico.anotacoes.find(a => !EhChk(a));

                // Se o volume ainda não tinha nenhum Card Mestre válido além do checkpoint,
                // promove o primeiro órfão a Card Mestre para hospedar os demais.
                if (!primeiroCardValido && orfaosCorrelacionados.length > 0) {
                    primeiroCardValido = orfaosCorrelacionados.shift();
                    primeiroCardValido.itensCorrelacionados = primeiroCardValido.itensCorrelacionados || [];
                    primeiroCardValido.subAnotacoes = primeiroCardValido.subAnotacoes || [];
                    
                    const idxSaida = topico.anotacoes.findIndex(a => a && a.tipo === 'checkpoint_saida');
                    if (idxSaida !== -1) topico.anotacoes.splice(idxSaida, 0, primeiroCardValido);
                    else topico.anotacoes.push(primeiroCardValido);
                }

                if (primeiroCardValido) {
                    if (orfaosCorrelacionados.length > 0) {
                        if (!Array.isArray(primeiroCardValido.itensCorrelacionados)) {
                            primeiroCardValido.itensCorrelacionados = [];
                        }
                        primeiroCardValido.itensCorrelacionados.push(...orfaosCorrelacionados);
                    }
                    if (orfaosSubAnotacoes.length > 0) {
                        if (!Array.isArray(primeiroCardValido.subAnotacoes)) {
                            primeiroCardValido.subAnotacoes = [];
                        }
                        primeiroCardValido.subAnotacoes.push(...orfaosSubAnotacoes);
                    }
                }
            }
        });

        // MUDANÇA ARQUITETURAL: Higienização de Chaves de Tese e Teses Fantasmas (v7.4)
        // Normaliza espaços nas pontas de `an.tese` e `diretrizesPorTese` já no carregamento do JSON,
        // garantindo visibilidade imediata dos nós de tese antes mesmo da primeira mutação.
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
            if (topico.diretrizesPorTese && typeof topico.diretrizesPorTese === 'object') {
                const mapaLimpo = {};
                for (const [k, nos] of Object.entries(topico.diretrizesPorTese)) {
                    if (!Array.isArray(nos) || nos.length === 0) continue;
                    const chaveLimpa = k.trim() || 'Tese Não Nomeada';
                    if (!mapaLimpo[chaveLimpa]) mapaLimpo[chaveLimpa] = [];
                    mapaLimpo[chaveLimpa].push(...nos);
                }
                topico.diretrizesPorTese = mapaLimpo;
            }
        });

        // Normalização retrocompatível de vínculos vivos com Peças Gerais (v7.3)
        pacote.dados.forEach(topico => {
            if (!Array.isArray(topico.vinculosGerais)) topico.vinculosGerais = [];
        });

        // MUDANÇA ARQUITETURAL: Auto-Healing de Checkpoints e Metadados de Volumes (v7.9)
        // Cura backups legados onde volumes foram excluídos na versão anterior, usando exclusivamente
        // relacionamentos por `id` e `volumeData.anteriorId` (imune a renomeações manuais de abas).
        (function sanearCadeiaDeVolumes(listaTopicos) {
            if (!Array.isArray(listaTopicos) || listaTopicos.length === 0) return;

            const idsExistentes = new Set(listaTopicos.map(t => t && t.id).filter(Boolean));
            const paisComSucessor = new Set();

            listaTopicos.forEach(t => {
                const antId = t?.volumeData?.anteriorId;
                if (antId && antId !== t.id && idsExistentes.has(antId)) {
                    paisComSucessor.add(antId);
                }
            });

            listaTopicos.forEach(t => {
                if (!t) return;
                const temSucessor = paisComSucessor.has(t.id);
                const antId = t.volumeData?.anteriorId || null;
                const temAntecessorValido = Boolean(antId && antId !== t.id && idsExistentes.has(antId));

                if (Array.isArray(t.anotacoes)) {
                    t.anotacoes = t.anotacoes.filter(an => {
                        if (!an || typeof an.tipo !== 'string') return true;
                        // Remove checkpoint_saida órfão quando nenhum outro volume descende deste tópico
                        if (an.tipo === 'checkpoint_saida' && !temSucessor) return false;
                        // Remove checkpoint_entrada órfão quando o volume antecessor não existe mais
                        if (an.tipo === 'checkpoint_entrada' && !temAntecessorValido) return false;
                        return true;
                    });
                }

                // Se o tópico perdeu o antecessor mas ainda tem sucessores, torna-se a nova raiz (Vol. I)
                if (t.volumeData && !temAntecessorValido && temSucessor) {
                    delete t.volumeData;
                } else if (t.volumeData && !temAntecessorValido && !temSucessor) {
                    // Tópico isolado sem antecessor nem sucessor: volta integralmente a tópico único
                    delete t.volumeData;
                    if (typeof t.nome === 'string') {
                        const limpo = t.nome.replace(/\s*\(Vol\.\s*[IVXLCDM]+\)$/i, '').trim();
                        if (limpo) t.nome = limpo;
                    }
                }
            });
        })(pacote.dados);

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
        _sessaoSeq++;
        _limparFilaPendente();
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

        // Restaura metadados no estado privado com isolamento de sessão
        _sessaoSeq++;
        _limparFilaPendente();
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
            const favoritoLegado = pacote.metadata.atalhosPdf ? pacote.metadata.atalhosPdf.favorito : null;
            window.FavoritosPanelManager.setState(pacote.metadata.favoritosDocumentos, favoritoLegado);
        }
        
        if (window.BalancaManager) {
            window.BalancaManager.restoreHtmlState(pacote.metadata.balancaHtml || null);
        }

        if (window.ContratoManager) {
            window.ContratoManager.setDados(pacote.metadata.contrato || null);
            if (typeof window.ContratoManager.setConfronto === 'function') {
                window.ContratoManager.setConfronto(pacote.metadata.contratoConfronto || null);
            }
        }

        // Restaura as tarefas na interface (Lida com backups legados via fallback para [])
        if (window.TaskManager) {
            window.TaskManager.setTarefasState(pacote.metadata.tarefas || []);
        }

        // Restaura o repositório de Peças Gerais e auto-vínculos (v7.3)
        if (window.GeneralPinsManager) {
            window.GeneralPinsManager.setMarcos(pacote.metadata.marcosExtracaoGerais || []);
            window.GeneralPinsManager.setAutoVincular(pacote.metadata.pecasGeraisAutoVincular || []);
        }

        // Restaura sumário e intervalos de peças (v7.4; null em backups legados)
        if (window.PecaContextManager) {
            window.PecaContextManager.setState(pacote.metadata.sumarioPecas || null);
        }

        // Restaura classe recursal preservando precedência auto vs. manual (backups legados voltam para 'auto')
        if (typeof window.definirClasseRecursal === 'function') {
            const classeSalva = pacote.metadata.classeRecursal;
            const origemSalva = pacote.metadata.classeRecursalOrigem === 'manual' ? 'manual' : 'auto';
            if (classeSalva === 'ap' || classeSalva === 'ro') {
                window.definirClasseRecursal(classeSalva, {
                    origem: origemSalva,
                    sobrescreverManual: true,
                    pularReconciliacao: true
                });
            } else {
                window.definirClasseRecursal('ro', {
                    origem: 'auto',
                    sobrescreverManual: true,
                    pularReconciliacao: true
                });
            }
        }

        // Restaura rabiscos vetoriais sobre o PDF e sobre as Anotações (v7.7; null em backups legados)
        if (window.PdfDrawingManager) {
            window.PdfDrawingManager.setState(
                pacote.metadata.desenhosPdf || null,
                pacote.metadata.desenhosAnotacoes || null
            );
        }

        // Restaura tarjas de anonimização LGPD (v7.8) e registra flag fail-closed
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

    /**
     * Executa a escrita física em disco usando handle e payload já fotografados.
     * @param {FileSystemFileHandle} handle
     * @param {string} payload
     */
    async function _escreverNoDisco(handle, payload) {
        if (!handle) return;
        const writable = await handle.createWritable();
        await writable.write(payload);
        await writable.close();
    }

    /**
     * Serializa topicos[] sincronamente e grava no arquivo de backup ativo
     * através de fila coalescente blindada contra TOCTOU e out-of-order commits.
     * Silencioso em caso de sucesso; lança erro para a UI tratar falhas.
     *
     * @param {Array} topicos  Array topicos[] do estado global de app.js
     */
    async function salvar(topicos) {
        const handleAtual = _fileHandle;
        if (!handleAtual) {
            console.warn('BackupManager.salvar(): nenhum arquivo de backup ativo.');
            return;
        }

        const sessaoSnapshot = _sessaoSeq;

        // Se já há escrita em andamento, coalesce o estado mais recente desta mesma sessão
        if (_gravandoAgora) {
            _topicosPendentes = topicos;
            _sessaoPendente   = sessaoSnapshot;
            if (!_promessaProxima) {
                _promessaProxima = new Promise((resolve, reject) => {
                    _resolverProxima = resolve;
                    _rejeitarProxima = reject;
                });
            }
            return _promessaProxima;
        }

        // Fotografa o JSON sincronamente ANTES de qualquer await (imune a encerrar() concorrente)
        const payloadInicial = _empacotar(topicos);
        _gravandoAgora = true;

        try {
            await _escreverNoDisco(handleAtual, payloadInicial);
        } finally {
            while (_topicosPendentes && _fileHandle && _sessaoPendente === _sessaoSeq) {
                const proximoHandle  = _fileHandle;
                const proximoPayload = _empacotar(_topicosPendentes);
                const resolver       = _resolverProxima;
                const rejeitar       = _rejeitarProxima;

                _topicosPendentes = null;
                _sessaoPendente   = null;
                _promessaProxima  = null;
                _resolverProxima  = null;
                _rejeitarProxima  = null;

                try {
                    await _escreverNoDisco(proximoHandle, proximoPayload);
                    if (resolver) resolver();
                } catch (err) {
                    if (rejeitar) rejeitar(err);
                }
            }
            _gravandoAgora = false;
        }
    }

    /**
     * Encerra a sessão, zerando completamente o estado privado.
     * Chamado por encerrarSessao() e novoProcesso() em app.js.
     */
    function encerrar() {
        _sessaoSeq++;
        _limparFilaPendente();
        _processoId         = null;
        _pdfHash            = null;
        _fileHandle         = null;
        _backupPossuiTarjas = false;
        if (window.RedactionManager) window.RedactionManager.reset();
        if (window.ContratoManager) {
            window.ContratoManager.setDados(null);
            if (typeof window.ContratoManager.setConfronto === 'function') {
                window.ContratoManager.setConfronto(null);
            }
        }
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

    /**
     * Atualiza o hash do PDF para a nova versão (Hot Swap / Retorno de Diligência)
     */
    async function atualizarHashPdf(arrayBuffer) {
        _pdfHash = await _calcularHash(arrayBuffer);
    }

    /**
     * Salva uma cópia de segurança independente em disco SEM alterar `_fileHandle`.
     * Garante que salvamentos automáticos futuros continuem gravando apenas no arquivo
     * principal do processo, preservando a fotografia pré-corte / pré-exclusão intacta.
     *
     * @param {Array}  topicos
     * @param {string} sufixo   Ex.: '_PRE_EXCLUSAO' ou '_PRE_CORTE'
     * @returns {Promise<boolean>} true se salvo; lança AbortError se cancelado pelo usuário
     */
    async function salvarCopiaSeguranca(topicos, sufixo = '_COPIA') {
        const baseNome = (window._nomeArquivoSugerido || (_processoId ? `${_processoId}.json` : 'backup_processo.json'));
        const nomeSugerido = baseNome.toLowerCase().endsWith('.json')
            ? baseNome.replace(/\.json$/i, `${sufixo}.json`)
            : `${baseNome}${sufixo}.json`;

        const handleCopia = await window.showSaveFilePicker({
            suggestedName: nomeSugerido,
            types: [{ description: 'Cópia de Segurança Juris Notes', accept: { 'application/json': ['.json'] } }]
        });

        const payload = _empacotar(topicos);
        await _escreverNoDisco(handleCopia, payload);
        return true;
    }

    /* ── Exportação da API ───────────────────────────── */
    return {
        iniciarSessao,
        carregarJson,
        validarPdf,
        salvar,
        salvarCopiaSeguranca,
        encerrar,
        getProcessoId,
        getPdfHash,
        isAtivo,
        setFileHandle,
        atualizarHashPdf,
        hasBackupRedactions: () => _backupPossuiTarjas
    };
})();

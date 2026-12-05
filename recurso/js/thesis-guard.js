/* ================================================
   js/thesis-guard.js
   Guardião Transacional de Nós de Ideias de Tese
   ================================================ */
window.ThesisGuard = (function () {
    'use strict';

    const CHAVE_SEM_TESE = 'Tese Não Nomeada';
    let _filaOrfaos = [];
    let _itemAtual = null;
    let _loteMultiploAtivo = false;
    let _salvamentoAdiado = false;
    let _nextQueueTimer = null;

    function _beforeUnloadHandler(e) {
        if (temDecisaoPendente()) {
            e.preventDefault();
            e.returnValue = '';
            return '';
        }
    }

    function _atualizarListenerBeforeUnload() {
        if (temDecisaoPendente()) {
            window.addEventListener('beforeunload', _beforeUnloadHandler);
        } else {
            window.removeEventListener('beforeunload', _beforeUnloadHandler);
        }
    }

    /**
     * Consulta usada pela Trava Central em `salvarBackupAutomatico()` (app-core.js)
     * para impedir gravação em disco enquanto o modal de decisão estiver aberto.
     */
    function temDecisaoPendente() {
        return Boolean(_itemAtual !== null || _filaOrfaos.length > 0);
    }

    function registrarSalvamentoAdiado() {
        _salvamentoAdiado = true;
    }

    /**
     * Função canônica única para resolver a chave de tese de qualquer Cartão Mestre.
     */
    function obterChaveTese(anotacao) {
        if (!anotacao || typeof anotacao.tese !== 'string') return CHAVE_SEM_TESE;
        const limpa = anotacao.tese.trim();
        return limpa !== '' ? limpa : CHAVE_SEM_TESE;
    }

    /**
     * Remove propriedades exclusivas de Cartão Mestre quando um cartão
     * vira correlacionado ou quando um correlacionado vira Nova Ideia.
     */
    function limparTeseFantasmaDeCard(card) {
        if (!card) return;
        delete card.tese;
        delete card.teseClassificacao;
    }

    /**
     * Clona um card mantendo referência O(1) para a string imutável `conteudo` (Base64/texto).
     */
    function _clonarCardLeve(card) {
        if (!card) return card;
        return {
            ...card,
            subAnotacoes: Array.isArray(card.subAnotacoes)
                ? card.subAnotacoes.map(s => ({ ...s }))
                : [],
            itensCorrelacionados: Array.isArray(card.itensCorrelacionados)
                ? card.itensCorrelacionados.map(c => ({
                    ...c,
                    subAnotacoes: Array.isArray(c.subAnotacoes)
                        ? c.subAnotacoes.map(s => ({ ...s }))
                        : []
                }))
                : []
        };
    }

    function _clonarTopicoLeveParaSnapshot(topico) {
        if (!topico) return null;
        const diretrizesTeseClone = {};
        if (topico.diretrizesPorTese && typeof topico.diretrizesPorTese === 'object') {
            for (const [k, arr] of Object.entries(topico.diretrizesPorTese)) {
                if (Array.isArray(arr)) {
                    diretrizesTeseClone[k] = arr.map(n => ({ ...n }));
                }
            }
        }
        return {
            ...topico,
            anotacoes: Array.isArray(topico.anotacoes)
                ? topico.anotacoes.map(_clonarCardLeve)
                : [],
            diretrizesGlobais: Array.isArray(topico.diretrizesGlobais)
                ? topico.diretrizesGlobais.map(n => ({ ...n }))
                : [],
            diretrizesPorTese: diretrizesTeseClone
        };
    }

    /**
     * Mescla arrays de Nós de Ideias protegendo contra colisão de `grupoId` (Pilhas).
     */
    function mesclarNosComSeguranca(arrayDestino, arrayNovos, forcarNovosUuids = false) {
        if (!Array.isArray(arrayDestino)) return Array.isArray(arrayNovos) ? [...arrayNovos] : [];
        if (!Array.isArray(arrayNovos) || arrayNovos.length === 0) return arrayDestino;

        const gruposExistentes = new Set(
            arrayDestino.map(n => n && n.grupoId).filter(Boolean)
        );
        const mapaReatribuicao = new Map();

        arrayNovos.forEach(no => {
            if (!no) return;
            const cloneNo = { ...no };
            if (forcarNovosUuids || !cloneNo.uuid) {
                cloneNo.uuid = 'id-' + crypto.randomUUID();
            }
            if (cloneNo.grupoId) {
                if (forcarNovosUuids || gruposExistentes.has(cloneNo.grupoId)) {
                    if (!mapaReatribuicao.has(cloneNo.grupoId)) {
                        mapaReatribuicao.set(cloneNo.grupoId, 'pilha-' + crypto.randomUUID());
                    }
                    cloneNo.grupoId = mapaReatribuicao.get(cloneNo.grupoId);
                }
            }
            arrayDestino.push(cloneNo);
        });

        return arrayDestino;
    }

    /**
     * Higieniza espaços nas extremidades tanto em `an.tese` quanto nas chaves de `diretrizesPorTese`.
     */
    function normalizarChavesDiretrizes(topico) {
        if (!topico) return;

        if (Array.isArray(topico.anotacoes)) {
            topico.anotacoes.forEach(an => {
                if (an && typeof an.tese === 'string') {
                    const limpa = an.tese.trim();
                    if (limpa === '') delete an.tese;
                    else an.tese = limpa;
                }
            });
        }

        if (!topico.diretrizesPorTese || typeof topico.diretrizesPorTese !== 'object') return;

        const novoMapa = {};
        for (const [chaveBruta, nos] of Object.entries(topico.diretrizesPorTese)) {
            if (!Array.isArray(nos) || nos.length === 0) continue;
            const chaveLimpa = chaveBruta.trim() || CHAVE_SEM_TESE;
            if (!novoMapa[chaveLimpa]) novoMapa[chaveLimpa] = [];
            mesclarNosComSeguranca(novoMapa[chaveLimpa], nos);
        }
        topico.diretrizesPorTese = novoMapa;
    }

    /**
     * Mapeia todas as chaves de tese atualmente ancoradas em `topico.anotacoes` (100% pura).
     */
    function mapearTesesAncoradas(topico) {
        const mapa = new Map();
        if (!topico || !Array.isArray(topico.anotacoes)) return mapa;

        topico.anotacoes.forEach((an, idx) => {
            if (!an || (window.JurisIndexUtils && window.JurisIndexUtils.ehCheckpoint(an))) return;
            const chave = obterChaveTese(an);
            if (!mapa.has(chave)) {
                mapa.set(chave, {
                    count: 0,
                    teseClassificacao: an.teseClassificacao || 'neutro',
                    primeiroIndice: idx
                });
            }
            const info = mapa.get(chave);
            info.count++;
            if ((!info.teseClassificacao || info.teseClassificacao === 'neutro') && an.teseClassificacao) {
                info.teseClassificacao = an.teseClassificacao;
            }
        });

        return mapa;
    }

    /**
     * PASSO 1 DA TRANSAÇÃO (100% PURO):
     */
    function capturarEstadoAntes(topico) {
        if (!topico) return null;
        return {
            topicoId: topico.id,
            ancorasAntes: mapearTesesAncoradas(topico),
            snapshotRollback: _clonarTopicoLeveParaSnapshot(topico)
        };
    }

    /**
     * PASSO 2 DA TRANSAÇÃO:
     * Verifica se alguma chave de `topico.diretrizesPorTese` perdeu todas as âncoras.
     */
    function verificarAposMutacao(topico, contextoAntes) {
        if (!topico || !topico.diretrizesPorTese) return false;
        normalizarChavesDiretrizes(topico);

        const ancorasDepois = mapearTesesAncoradas(topico);
        const novosOrfaosDestaMutacao = [];

        for (const [chaveTese, listaNos] of Object.entries(topico.diretrizesPorTese)) {
            if (!Array.isArray(listaNos) || listaNos.length === 0) continue;

            if (!ancorasDepois.has(chaveTese)) {
                const metaAnterior = contextoAntes && contextoAntes.ancorasAntes
                    ? contextoAntes.ancorasAntes.get(chaveTese)
                    : null;

                const jaNaFila = _filaOrfaos.some(
                    i => i.topicoId === topico.id && i.nomeTese === chaveTese
                );

                if (!jaNaFila && (!_itemAtual || _itemAtual.nomeTese !== chaveTese)) {
                    novosOrfaosDestaMutacao.push({
                        modo: 'orfao',
                        topicoId: topico.id,
                        nomeTese: chaveTese,
                        chaveNovaHomonima: null,
                        teseClassificacao: metaAnterior ? metaAnterior.teseClassificacao : 'neutro',
                        nos: listaNos.map(n => ({ ...n })),
                        snapshotRollback: contextoAntes ? contextoAntes.snapshotRollback : null
                    });
                }
            }
        }

        if (novosOrfaosDestaMutacao.length > 0) {
            _filaOrfaos.push(...novosOrfaosDestaMutacao);
            _loteMultiploAtivo = (_filaOrfaos.length + (_itemAtual ? 1 : 0)) > 1;
            _atualizarListenerBeforeUnload();
            if (!_itemAtual) {
                _processarProximoDaFila();
            }
            return true;
        }

        return false;
    }

    /**
     * Caso especial de `salvarTese`: quando o usuário renomeia um bloco de tese (de `chaveAntiga`
     * para `chaveNova`), mas existe outro grupo não contíguo que ainda usa `chaveAntiga`.
     * Abre o mesmo modal com opções explícitas (Mover, Copiar para ambos ou Manter na original).
     */
    function perguntarDestinoRenomeacaoHomonima(topico, chaveAntiga, chaveNova, contextoAntes) {
        if (!topico || !topico.diretrizesPorTese || !Array.isArray(topico.diretrizesPorTese[chaveAntiga])) return false;
        const listaNos = topico.diretrizesPorTese[chaveAntiga];
        if (listaNos.length === 0) return false;

        _filaOrfaos.push({
            modo: 'divisao_homonima',
            topicoId: topico.id,
            nomeTese: chaveAntiga,
            chaveNovaHomonima: chaveNova,
            teseClassificacao: 'neutro',
            nos: listaNos.map(n => ({ ...n })),
            snapshotRollback: contextoAntes ? contextoAntes.snapshotRollback : null
        });

        _atualizarListenerBeforeUnload();
        if (!_itemAtual) {
            _processarProximoDaFila();
        }
        return true;
    }

    function inspecionarSessaoRestaurada(listaTopicos) {
        if (!Array.isArray(listaTopicos)) return;
        listaTopicos.forEach(topico => {
            verificarAposMutacao(topico, null);
        });
    }

    function _processarProximoDaFila() {
        if (_filaOrfaos.length === 0) {
            _itemAtual = null;
            _loteMultiploAtivo = false;
            _atualizarListenerBeforeUnload();
            if (_salvamentoAdiado && typeof window.salvarBackupAutomatico === 'function') {
                _salvamentoAdiado = false;
                window.salvarBackupAutomatico();
            }
            return;
        }

        _itemAtual = _filaOrfaos.shift();
        _atualizarListenerBeforeUnload();

        const topico = typeof topicos !== 'undefined'
            ? topicos.find(t => t.id === _itemAtual.topicoId)
            : null;

        if (!topico) {
            _itemAtual = null;
            _processarProximoDaFila();
            return;
        }

        _abrirModalDOM(topico, _itemAtual);
    }

    function _escapar(str) {
        if (window.TopicsManager && typeof TopicsManager.escaparHTML === 'function') {
            return TopicsManager.escaparHTML(str || '');
        }
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _abrirModalDOM(topico, itemOrfao) {
        const backdrop = document.getElementById('redirecionar-nos-tese-backdrop');
        const modal = document.getElementById('modal-redirecionar-nos-tese');
        if (!backdrop || !modal) return;

        const isDivisaoHomonima = itemOrfao.modo === 'divisao_homonima';
        const descEl = document.getElementById('descricao-modal-redirecionar-tese');
        if (descEl) {
            if (isDivisaoHomonima) {
                descEl.innerHTML = `Você renomeou este grupo para <strong style="color:#6a1b9a;">"${_escapar(itemOrfao.chaveNovaHomonima)}"</strong>, mas outro grupo separado no tópico ainda utiliza a tese <strong style="color:#6a1b9a;">"${_escapar(itemOrfao.nomeTese)}"</strong>. Como deseja direcionar os Nós de Ideias abaixo?`;
            } else {
                descEl.innerHTML = `O grupo de ideias que sustentava o Cartão de Tese <strong id="nome-tese-orfa-display" style="color: #6a1b9a;">"${_escapar(itemOrfao.nomeTese)}"</strong> deixou de existir. Escolha para qual Grupo de Ideias (já com a numeração atualizada) deseja enviar estes Nós de Ideias:`;
            }
        }

        document.getElementById('badge-qtd-nos-orfaos').textContent = `${itemOrfao.nos.length} nó(s)`;

        const btnDesfazer = document.getElementById('btn-desfazer-mutacao-tese');
        if (btnDesfazer) {
            btnDesfazer.style.display = itemOrfao.snapshotRollback ? 'inline-flex' : 'none';
        }

        const btnExcluir = document.getElementById('btn-excluir-nos-orfaos');
        if (btnExcluir) {
            btnExcluir.style.display = isDivisaoHomonima ? 'none' : 'inline-flex';
        }

        const avisoMultiplos = document.getElementById('aviso-multiplos-orfaos-rollback');
        if (avisoMultiplos) {
            avisoMultiplos.style.display = (_loteMultiploAtivo && itemOrfao.snapshotRollback) ? 'block' : 'none';
        }

        const inputTituloHerdar = document.getElementById('input-novo-titulo-tese-herdar');
        if (inputTituloHerdar) {
            inputTituloHerdar.value = itemOrfao.nomeTese !== CHAVE_SEM_TESE ? itemOrfao.nomeTese : '';
        }

        const previewBox = document.getElementById('lista-preview-nos-orfaos');
        previewBox.innerHTML = itemOrfao.nos.map(no => {
            const intencao = (no.intencao || 'premissa').toUpperCase();
            return `
                <div class="orphan-node-item">
                    <span class="orphan-node-intent-tag">${_escapar(intencao)}</span>
                    <span style="flex: 1;">${_escapar(no.texto)}</span>
                </div>
            `;
        }).join('');

        const select = document.getElementById('select-destino-nos-tese');
        select.innerHTML = '';

        if (isDivisaoHomonima) {
            const optMover = document.createElement('option');
            optMover.value = 'homonima:mover';
            optMover.dataset.temTese = 'true';
            optMover.textContent = `➡️ Mover nós exclusivamente para a nova tese "${itemOrfao.chaveNovaHomonima}"`;
            select.appendChild(optMover);

            const optCopiar = document.createElement('option');
            optCopiar.value = 'homonima:copiar';
            optCopiar.dataset.temTese = 'true';
            optCopiar.textContent = `📑 Copiar nós para "${itemOrfao.chaveNovaHomonima}" (mantendo também em "${itemOrfao.nomeTese}")`;
            select.appendChild(optCopiar);

            const optManter = document.createElement('option');
            optManter.value = 'homonima:manter';
            optManter.dataset.temTese = 'true';
            optManter.textContent = `🔒 Manter nós apenas na tese original "${itemOrfao.nomeTese}"`;
            select.appendChild(optManter);
        } else {
            const mapaVisual = window.JurisIndexUtils
                ? window.JurisIndexUtils.construirMapaVisual(topico.anotacoes)
                : new Map();

            topico.anotacoes.forEach((an, realIdx) => {
                if (!an || (window.JurisIndexUtils && window.JurisIndexUtils.ehCheckpoint(an))) return;
                if (!an.uuid) an.uuid = 'id-' + crypto.randomUUID();

                const numVisual = mapaVisual.get(realIdx) || (realIdx + 1);
                const temTeseNomeada = Boolean(an.tese && an.tese.trim() !== '');
                const docResumo = an.documento || 'Documento';
                const qtdCardsGrupo = 1 + (Array.isArray(an.itensCorrelacionados) ? an.itensCorrelacionados.length : 0);

                const option = document.createElement('option');
                option.value = `grupo:${an.uuid}`;
                option.dataset.temTese = temTeseNomeada ? 'true' : 'false';

                if (temTeseNomeada) {
                    option.textContent = `Grupo de Ideias #${numVisual} — ⚖️ Tese: "${an.tese.trim()}" (${qtdCardsGrupo} card(s))`;
                } else {
                    option.textContent = `Grupo de Ideias #${numVisual} — ⚠️ [Sem Cartão de Tese] (${docResumo} • ${qtdCardsGrupo} card(s))`;
                }
                select.appendChild(option);
            });

            const optGlobal = document.createElement('option');
            optGlobal.value = 'global';
            optGlobal.dataset.temTese = 'true';
            optGlobal.textContent = '🌐 Converter em Diretrizes Globais do Tópico';
            select.appendChild(optGlobal);
        }

        aoTrocarDestinoUI(select.value);

        modal.style.display = 'flex';

        if (window.JurisBackdrop) {
            const elevatedZ = parseInt(
                getComputedStyle(document.documentElement).getPropertyValue('--z-juris-prompt'),
                10
            ) || 5000;
            window.JurisBackdrop.open({
                id: 'thesis-guard',
                backdropEl: backdrop,
                modalEl: modal,
                displayMode: 'class',
                visibleClass: 'active',
                baseZ: elevatedZ,
                closeOnBackdropClick: false,
                // Escape só "desfaz" quando há snapshot; sessão restaurada exige decisão explícita
                closeOnEsc: Boolean(itemOrfao.snapshotRollback),
                initialFocus: '#select-destino-nos-tese',
                onClose: ({ force } = {}) => {
                    // Idempotência: ecos de fechamentos iniciados pelo próprio guard saem aqui
                    if (!_itemAtual) return;
                    if (force) {
                        _abortarTransacoesPendentes();
                    } else {
                        desfazerOperacao();
                    }
                }
            });
        } else {
            backdrop.style.display = 'block';
            requestAnimationFrame(() => backdrop.classList.add('active'));
        }
    }

    function aoTrocarDestinoUI(valorSelecionado) {
        const select = document.getElementById('select-destino-nos-tese');
        const boxSemTese = document.getElementById('box-opcoes-grupo-sem-tese');
        if (!select || !boxSemTese) return;

        const opt = select.options[select.selectedIndex];
        const isGrupoSemTese = Boolean(
            opt && opt.dataset.temTese === 'false' && valorSelecionado && valorSelecionado.startsWith('grupo:')
        );
        boxSemTese.style.display = isGrupoSemTese ? 'block' : 'none';
    }

    function confirmarRedirecionamento() {
        if (!_itemAtual) return;
        const topico = topicos.find(t => t.id === _itemAtual.topicoId);
        if (!topico) return _fecharModal();

        const select = document.getElementById('select-destino-nos-tese');
        const destino = select ? select.value : 'global';
        const nosParaMover = _itemAtual.nos || [];
        const teseAntiga = _itemAtual.nomeTese;
        const classificacaoAntiga = _itemAtual.teseClassificacao || 'neutro';

        if (_itemAtual.modo === 'divisao_homonima') {
            const chaveNova = _itemAtual.chaveNovaHomonima;
            if (!topico.diretrizesPorTese) topico.diretrizesPorTese = {};

            if (destino === 'homonima:mover') {
                if (!Array.isArray(topico.diretrizesPorTese[chaveNova])) topico.diretrizesPorTese[chaveNova] = [];
                mesclarNosComSeguranca(topico.diretrizesPorTese[chaveNova], nosParaMover);
                delete topico.diretrizesPorTese[teseAntiga];
                exibirToast(`Nós movidos exclusivamente para "${chaveNova}"!`, 'sucesso');
            } else if (destino === 'homonima:copiar') {
                if (!Array.isArray(topico.diretrizesPorTese[chaveNova])) topico.diretrizesPorTese[chaveNova] = [];
                mesclarNosComSeguranca(topico.diretrizesPorTese[chaveNova], nosParaMover, true);
                exibirToast(`Nós copiados para "${chaveNova}" e mantidos em "${teseAntiga}"!`, 'sucesso');
            } else {
                exibirToast(`Nós mantidos apenas na tese original "${teseAntiga}".`, 'info');
            }
        } else {
            if (topico.diretrizesPorTese && topico.diretrizesPorTese[teseAntiga]) {
                delete topico.diretrizesPorTese[teseAntiga];
            }

            if (destino === 'global') {
                if (!Array.isArray(topico.diretrizesGlobais)) topico.diretrizesGlobais = [];
                mesclarNosComSeguranca(topico.diretrizesGlobais, nosParaMover);
                exibirToast(`${nosParaMover.length} nó(s) transferido(s) para Diretrizes Globais!`, 'sucesso');
            } else if (destino.startsWith('grupo:')) {
                const uuidAlvo = destino.slice('grupo:'.length);
                const cardAlvo = topico.anotacoes.find(a => a && a.uuid === uuidAlvo);

                if (cardAlvo) {
                    if (!topico.diretrizesPorTese) topico.diretrizesPorTese = {};
                    const jaTemTeseNomeada = Boolean(cardAlvo.tese && cardAlvo.tese.trim() !== '');

                    if (jaTemTeseNomeada) {
                        const chaveDestino = obterChaveTese(cardAlvo);
                        if (!Array.isArray(topico.diretrizesPorTese[chaveDestino])) {
                            topico.diretrizesPorTese[chaveDestino] = [];
                        }
                        mesclarNosComSeguranca(topico.diretrizesPorTese[chaveDestino], nosParaMover);
                        exibirToast(`Nós mesclados ao Cartão de Tese "${chaveDestino}"!`, 'sucesso');
                    } else {
                        const inputNovoTitulo = document.getElementById('input-novo-titulo-tese-herdar');
                        const tituloEscolhido = inputNovoTitulo ? inputNovoTitulo.value.trim() : '';

                        if (tituloEscolhido !== '') {
                            cardAlvo.tese = tituloEscolhido;
                            if (!cardAlvo.teseClassificacao || cardAlvo.teseClassificacao === 'neutro') {
                                cardAlvo.teseClassificacao = classificacaoAntiga;
                            }
                        }

                        const chaveFinal = obterChaveTese(cardAlvo);
                        if (!Array.isArray(topico.diretrizesPorTese[chaveFinal])) {
                            topico.diretrizesPorTese[chaveFinal] = [];
                        }
                        mesclarNosComSeguranca(topico.diretrizesPorTese[chaveFinal], nosParaMover);
                        exibirToast(`Cartão de Tese "${chaveFinal}" e seus nós vinculados ao grupo escolhido!`, 'sucesso');
                    }
                }
            }
        }

        _salvamentoAdiado = true;
        _fecharModal();
        if (typeof renderizarTopicos === 'function') renderizarTopicos();
    }

    function descartarNosOrfaos() {
        if (!_itemAtual) return;
        if (!confirm(`Tem certeza que deseja excluir permanentemente os ${_itemAtual.nos.length} nó(s) da tese "${_itemAtual.nomeTese}"?`)) {
            return;
        }

        const topico = topicos.find(t => t.id === _itemAtual.topicoId);
        if (topico && topico.diretrizesPorTese) {
            delete topico.diretrizesPorTese[_itemAtual.nomeTese];
        }

        exibirToast('Nós de ideia da tese extinta foram excluídos.', 'info');
        _salvamentoAdiado = true;
        _fecharModal();
        if (typeof renderizarTopicos === 'function') renderizarTopicos();
    }

    function desfazerOperacao() {
        if (!_itemAtual) return;
        if (!_itemAtual.snapshotRollback) {
            // Defensivo: a chave órfã NÃO é apagada; será reapresentada
            exibirToast('Decisão adiada: os Nós de Ideias continuam preservados e serão apresentados novamente.', 'aviso');
            _fecharModal();
            return;
        }

        const idxTopico = topicos.findIndex(t => t.id === _itemAtual.topicoId);
        if (idxTopico !== -1) {
            topicos[idxTopico] = _clonarTopicoLeveParaSnapshot(_itemAtual.snapshotRollback);
        }

        _filaOrfaos = _filaOrfaos.filter(i => i.topicoId !== _itemAtual.topicoId);
        _loteMultiploAtivo = false;
        _salvamentoAdiado = true;

        _fecharModal();
        // Estado já consistente: nenhuma exceção pode vazar para o handler do JurisBackdrop
        let renderOk = true;
        try {
            if (typeof renderizarTopicos === 'function') renderizarTopicos();
            if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        } catch (err) {
            renderOk = false;
            console.error('[ThesisGuard] Rollback aplicado, mas a re-renderização falhou:', err);
        }
        exibirToast(
            renderOk
                ? 'Alteração desfeita. O grupo de ideias e o Cartão de Tese foram restaurados.'
                : 'Alteração desfeita e salva, mas a tela não foi atualizada. Troque de aba para recarregar a visualização.',
            renderOk ? 'info' : 'aviso'
        );
    }

    function _abortarTransacoesPendentes() {
        clearTimeout(_nextQueueTimer);
        _nextQueueTimer = null;
        _filaOrfaos = [];
        _itemAtual = null;
        _loteMultiploAtivo = false;
        _salvamentoAdiado = false;
        _atualizarListenerBeforeUnload();

        const modal = document.getElementById('modal-redirecionar-nos-tese');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('thesis-guard', { restoreFocus: false });
        } else {
            const backdrop = document.getElementById('redirecionar-nos-tese-backdrop');
            if (backdrop) {
                backdrop.classList.remove('active');
                backdrop.style.display = 'none';
            }
        }
    }

    function _fecharModal(options = {}) {
        // Desarma a transação ANTES de fechar a camada (convenção JurisPrompt/Favoritos)
        _itemAtual = null;
        clearTimeout(_nextQueueTimer);
        _nextQueueTimer = null;

        const restoreFocus = (options && options.restoreFocus !== undefined) ? options.restoreFocus : false;
        const backdrop = document.getElementById('redirecionar-nos-tese-backdrop');
        const modal = document.getElementById('modal-redirecionar-nos-tese');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('thesis-guard', { restoreFocus });
        } else if (backdrop) {
            backdrop.classList.remove('active');
            setTimeout(() => { backdrop.style.display = 'none'; }, 250);
        }

        if (_filaOrfaos.length > 0) {
            _nextQueueTimer = setTimeout(() => {
                _nextQueueTimer = null;
                _processarProximoDaFila();
            }, 280);
        } else {
            _loteMultiploAtivo = false;
            _atualizarListenerBeforeUnload();
            if (_salvamentoAdiado && typeof window.salvarBackupAutomatico === 'function') {
                _salvamentoAdiado = false;
                window.salvarBackupAutomatico();
            }
        }
    }

    function validarInvariantes(topico) {
        const t = topico || (typeof topicos !== 'undefined' && window.TopicsManager ? topicos.find(x => x.id === TopicsManager.getActiveTabId()) : null);
        if (!t) return { ok: true, alertas: [] };

        const alertas = [];
        const ancoras = mapearTesesAncoradas(t);

        for (const [k, nos] of Object.entries(t.diretrizesPorTese || {})) {
            if (Array.isArray(nos) && nos.length > 0 && !ancoras.has(k)) {
                alertas.push(`Chave órfã em diretrizesPorTese: "${k}" (${nos.length} nós)`);
            }
        }

        (t.anotacoes || []).forEach((an, idx) => {
            (an.itensCorrelacionados || []).forEach((corr, cIdx) => {
                if (corr.tese || corr.teseClassificacao) {
                    alertas.push(`Tese fantasma no correlacionado [${idx}.${cIdx}]: "${corr.tese}"`);
                }
            });
        });

        return { ok: alertas.length === 0, alertas };
    }

    return {
        CHAVE_SEM_TESE,
        temDecisaoPendente,
        registrarSalvamentoAdiado,
        abortarTransacoesPendentes: _abortarTransacoesPendentes,
        obterChaveTese,
        limparTeseFantasmaDeCard,
        mesclarNosComSeguranca,
        normalizarChavesDiretrizes,
        mapearTesesAncoradas,
        capturarEstadoAntes,
        verificarAposMutacao,
        perguntarDestinoRenomeacaoHomonima,
        inspecionarSessaoRestaurada,
        aoTrocarDestinoUI,
        confirmarRedirecionamento,
        descartarNosOrfaos,
        desfazerOperacao,
        validarInvariantes
    };
})();
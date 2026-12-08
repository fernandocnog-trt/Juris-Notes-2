/* ================================================
   ed_general-pins-manager.js — v1.1
   Repositório Geral de Peças Processuais (ED — Aba Oculta)
   Modelo Referencial ciente de Polo:
   topico.vinculosGerais[] (`docTipo|polo`) -> metadata.marcosExtracaoGerais[]
   ================================================ */
window.GeneralPinsManager = (function () {
    'use strict';

    const GENERAL_ID = '__JURIS_GERAL__';
    const VIRTUAL_TOPIC = Object.freeze({
        id: GENERAL_ID,
        nome: 'Peças Gerais (Processo)',
        cor: '#4f46e5',
        optionClass: 'jcs-option--geral',
        iconHtml: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="width:14px; height:14px; color:#4f46e5; flex-shrink:0;"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>`
    });

    let _marcosGerais = [];
    let _autoVincularSet = new Set(); // Armazena chaves compostas normalizadas (`docTipo|polo`)
    let _forcarDestinoGeral = false;
    let _ultimoDestinoId = null;
    let _ultimoMarcoPendente = null; // { destinoId, docTipo, docLabel, polo, proximaFronteira: 'fim' | 'inicio' }
    let _eventosModalRegistrados = false;
    let _confirmacaoTimer = null;

    function _escapar(str) {
        if (!str) return '';
        if (window.TopicsManager && typeof TopicsManager.escaparHTML === 'function') {
            return TopicsManager.escaparHTML(str);
        }
        return String(str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function _normalizarPolo(polo) {
        if (window.JurisPecas && typeof JurisPecas.normalizarPolo === 'function') {
            return JurisPecas.normalizarPolo(polo);
        }
        const limpo = polo ? String(polo).trim() : '';
        return limpo || 'Comum';
    }

    function _gerarChave(docTipo, polo = 'Comum') {
        if (window.JurisPecas && typeof JurisPecas.gerarChaveComposta === 'function') {
            return JurisPecas.gerarChaveComposta(docTipo, polo);
        }
        return `${String(docTipo || '').trim()}|${_normalizarPolo(polo)}`;
    }

    function _normalizarChave(chaveOuDocTipo, poloOpcional = null) {
        if (window.JurisPecas && typeof JurisPecas.normalizarChave === 'function') {
            return JurisPecas.normalizarChave(chaveOuDocTipo, poloOpcional);
        }
        if (poloOpcional !== null && poloOpcional !== undefined) {
            return _gerarChave(chaveOuDocTipo, poloOpcional);
        }
        const str = String(chaveOuDocTipo || '');
        const sepIdx = str.indexOf('|');
        if (sepIdx === -1) return _gerarChave(str, 'Comum');
        return _gerarChave(str.slice(0, sepIdx), str.slice(sepIdx + 1));
    }

    function _obterTotalPaginasPdf() {
        return window.PdfEngine?.getPdfDoc?.()?.numPages || null;
    }

    function _obterTopicoAtivo() {
        const activeId = (typeof TopicsManager !== 'undefined') ? TopicsManager.getActiveTabId() : null;
        if (!activeId || typeof topicos === 'undefined') return null;
        return topicos.find(t => t.id === activeId) || null;
    }

    function getMarcos() {
        return _marcosGerais.map(m => ({ ...m }));
    }

    function setMarcos(lista) {
        _marcosGerais = Array.isArray(lista)
            ? lista
                .filter(m => m && m.docTipo && m.fronteira)
                .map(m => ({ ...m, polo: _normalizarPolo(m.polo) }))
            : [];
        atualizarIndicadoresUI();
    }

    function getAutoVincular() {
        return Array.from(_autoVincularSet);
    }

    function setAutoVincular(lista) {
        _autoVincularSet = new Set(
            Array.isArray(lista)
                ? lista.filter(Boolean).map(v => _normalizarChave(v))
                : []
        );
    }

    function obterVinculosIniciaisParaNovoTopico() {
        const chavesExistentes = new Set(_marcosGerais.map(m => _gerarChave(m.docTipo, m.polo)));
        return Array.from(_autoVincularSet).filter(chave => chavesExistentes.has(chave));
    }

    /**
     * Conta quantos tópicos utilizam efetivamente esta peça geral (sem sobrescrita própria).
     * Aceita:
     *  - contarVinculos(chaveComposta, listaTopicos?)
     *  - contarVinculos(docTipo, polo, listaTopicos?)
     */
    function contarVinculos(chaveOuDocTipo, poloOuLista = null, listaTopicos = null) {
        let chaveAlvo;
        let lista;

        if (Array.isArray(poloOuLista)) {
            chaveAlvo = _normalizarChave(chaveOuDocTipo);
            lista = poloOuLista;
        } else if (typeof poloOuLista === 'string') {
            chaveAlvo = _gerarChave(chaveOuDocTipo, poloOuLista);
            lista = Array.isArray(listaTopicos) ? listaTopicos : (typeof topicos !== 'undefined' ? topicos : []);
        } else {
            chaveAlvo = _normalizarChave(chaveOuDocTipo);
            lista = Array.isArray(listaTopicos) ? listaTopicos : (typeof topicos !== 'undefined' ? topicos : []);
        }

        return lista.filter(t => {
            const temVinculo = Array.isArray(t.vinculosGerais)
                && t.vinculosGerais.some(v => _normalizarChave(v) === chaveAlvo);
            if (!temVinculo) return false;
            const temProprio = Array.isArray(t.marcosExtracao)
                && t.marcosExtracao.some(m => _gerarChave(m.docTipo, m.polo) === chaveAlvo);
            return !temProprio;
        }).length;
    }

    function reset() {
        _marcosGerais = [];
        _autoVincularSet.clear();
        _forcarDestinoGeral = false;
        _ultimoDestinoId = null;
        _ultimoMarcoPendente = null;
        clearTimeout(_confirmacaoTimer);
        fecharModal({ force: true });
        atualizarIndicadoresUI();
    }

    function salvarMarco(payload) {
        const polo = _normalizarPolo(payload.polo);
        const seg = (Number.isInteger(Number(payload.segmento)) && Number(payload.segmento) >= 1)
            ? Number(payload.segmento)
            : 1;
        const normalizado = { ...payload, polo, segmento: seg };
        if (normalizado.fronteira !== 'fim' || !normalizado.continua) {
            delete normalizado.continua;
        }

        _marcosGerais = _marcosGerais.filter(
            m => !(m.docTipo === normalizado.docTipo && _normalizarPolo(m.polo) === polo && (m.segmento || 1) === seg && m.fronteira === normalizado.fronteira)
        );
        _marcosGerais.push(normalizado);

        // Garante invariante (Fix A2): `continua` só pode permanecer no fim de maior segmento da chave `docTipo|polo`
        if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
            JurisPecas.normalizarContinua(_marcosGerais, normalizado.docTipo, polo);
        }

        atualizarIndicadoresUI();
        return Boolean(normalizado.continua);
    }

    function registrarUltimoMarcoSalvo(destinoId, docTipo, docLabel, fronteira, polo = 'Comum', continua = false) {
        const poloNorm = _normalizarPolo(polo);
        _ultimoDestinoId = destinoId;

        if (fronteira === 'inicio') {
            _ultimoMarcoPendente = { destinoId, docTipo, docLabel: docLabel || null, polo: poloNorm, proximaFronteira: 'fim' };
        } else if (fronteira === 'fim' && continua) {
            _ultimoMarcoPendente = { destinoId, docTipo, docLabel: docLabel || null, polo: poloNorm, proximaFronteira: 'inicio' };
        } else if (
            fronteira === 'fim' &&
            _ultimoMarcoPendente &&
            _ultimoMarcoPendente.destinoId === destinoId &&
            _ultimoMarcoPendente.docTipo === docTipo &&
            _normalizarPolo(_ultimoMarcoPendente.polo) === poloNorm
        ) {
            _ultimoMarcoPendente = null;
        }
    }

    function limparSugestaoSeCorresponder(destinoId, docTipo, polo = 'Comum') {
        const poloNorm = _normalizarPolo(polo);
        if (
            _ultimoMarcoPendente &&
            _ultimoMarcoPendente.destinoId === destinoId &&
            _ultimoMarcoPendente.docTipo === docTipo &&
            _normalizarPolo(_ultimoMarcoPendente.polo) === poloNorm
        ) {
            _ultimoMarcoPendente = null;
        }
    }

    function consumirSugestaoProximaMarcacao(listaTopicos, activeTabId) {
        const topicosValidos = Array.isArray(listaTopicos) ? listaTopicos : [];
        const existeDestino = (id) => id === GENERAL_ID || topicosValidos.some(t => t.id === id);

        if (_forcarDestinoGeral) {
            _forcarDestinoGeral = false;
            if (_ultimoMarcoPendente && _ultimoMarcoPendente.destinoId === GENERAL_ID) {
                const { docTipo, docLabel, polo, proximaFronteira } = _ultimoMarcoPendente;
                const poloNorm = _normalizarPolo(polo);
                const chaveAlvo = _gerarChave(docTipo, poloNorm);
                const par = window.JurisPecas
                    ? JurisPecas.agruparPares(_marcosGerais).find(p => p.chave === chaveAlvo)
                    : null;
                const aindaPendente = par && (
                    (proximaFronteira === 'fim' && par.trechos.some(t => t.inicio && !t.fim)) ||
                    (proximaFronteira === 'inicio' && par.aguardandoContinuacao)
                );
                if (aindaPendente) {
                    return { destinoId: GENERAL_ID, docTipo, docLabel, polo: poloNorm, fronteira: proximaFronteira };
                }
                _ultimoMarcoPendente = null;
            }
            return { destinoId: GENERAL_ID, docTipo: null, docLabel: null, polo: 'Comum', fronteira: 'inicio' };
        }

        if (_ultimoMarcoPendente && existeDestino(_ultimoMarcoPendente.destinoId)) {
            const { destinoId, docTipo, docLabel, polo, proximaFronteira } = _ultimoMarcoPendente;
            const poloNorm = _normalizarPolo(polo);
            const chaveAlvo = _gerarChave(docTipo, poloNorm);
            const marcosDoDestino = destinoId === GENERAL_ID
                ? _marcosGerais
                : (topicosValidos.find(t => t.id === destinoId)?.marcosExtracao || []);

            const par = window.JurisPecas
                ? JurisPecas.agruparPares(marcosDoDestino).find(p => p.chave === chaveAlvo)
                : null;

            const aindaPendente = par && (
                (proximaFronteira === 'fim' && par.trechos.some(t => t.inicio && !t.fim)) ||
                (proximaFronteira === 'inicio' && par.aguardandoContinuacao)
            );

            if (aindaPendente) {
                return { destinoId, docTipo, docLabel, polo: poloNorm, fronteira: proximaFronteira };
            }
            _ultimoMarcoPendente = null;
        }

        let destinoPadrao = GENERAL_ID;
        if (topicosValidos.length > 0) {
            if (_ultimoDestinoId && existeDestino(_ultimoDestinoId)) {
                destinoPadrao = _ultimoDestinoId;
            } else {
                destinoPadrao = activeTabId && existeDestino(activeTabId) ? activeTabId : GENERAL_ID;
            }
        }

        return { destinoId: destinoPadrao, docTipo: null, docLabel: null, polo: 'Comum', fronteira: 'inicio' };
    }

    function encerrarContinuacao(chaveOuDocTipo, segmentoOuPolo = null, segmentoOpcional = null) {
        if (!chaveOuDocTipo) return;
        let chaveAlvo;
        let segRaw;
        if (typeof segmentoOuPolo === 'string' && !/^\d+$/.test(segmentoOuPolo.trim())) {
            chaveAlvo = _normalizarChave(chaveOuDocTipo, segmentoOuPolo);
            segRaw = segmentoOpcional;
        } else {
            chaveAlvo = _normalizarChave(chaveOuDocTipo);
            segRaw = segmentoOuPolo;
        }

        const fins = _marcosGerais.filter(
            m => m.fronteira === 'fim' && _gerarChave(m.docTipo, m.polo) === chaveAlvo
        );
        if (fins.length === 0) return;

        const segParsed = (segRaw !== null && segRaw !== undefined && segRaw !== '')
            ? parseInt(segRaw, 10)
            : NaN;
        const segAlvo = Number.isInteger(segParsed)
            ? segParsed
            : Math.max(...fins.map(m => m.segmento || 1));

        const marco = fins.find(m => (m.segmento || 1) === segAlvo);
        if (!marco) return;

        delete marco.continua;
        if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
            JurisPecas.normalizarContinua(_marcosGerais, chaveAlvo);
        }
        limparSugestaoSeCorresponder(GENERAL_ID, marco.docTipo, marco.polo);

        const parAtualizado = window.JurisPecas
            ? JurisPecas.agruparPares(_marcosGerais, _obterTotalPaginasPdf()).find(p => p.chave === chaveAlvo)
            : null;
        const aindaIncompleta = Boolean(parAtualizado && !parAtualizado.completa);
        exibirToast(
            aindaIncompleta
                ? 'Continuação encerrada. Complete os trechos pendentes para liberar a exportação.'
                : 'Continuação encerrada: peça pronta para exportação.',
            aindaIncompleta ? 'info' : 'sucesso'
        );

        atualizarIndicadoresUI();

        const modalGeral = document.getElementById('modal-extrator-geral');
        if (modalGeral && modalGeral.style.display !== 'none') {
            renderizarListaModal();
        }
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
        if (window.PecaContextManager) window.PecaContextManager.reconciliarEmbargosComAlfinete();
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();

        if (window.ExportManager) {
            if (typeof ExportManager.atualizarPainelExportacao === 'function') {
                ExportManager.atualizarPainelExportacao();
            } else {
                const hubModal = document.getElementById('modal-exportacao-avancada');
                if (hubModal && hubModal.style.display !== 'none') {
                    ExportManager.abrirPainelExportacao();
                }
            }
        }
    }

    function obterPecasAgrupadas() {
        return window.JurisPecas
            ? JurisPecas.agruparPares(_marcosGerais, _obterTotalPaginasPdf())
            : [];
    }

    function atualizarIndicadoresUI() {
        const pecas = obterPecasAgrupadas();
        const totalProntas = pecas.filter(p => p.completa && !p.invalida).length;
        const totalGrupos = pecas.length;

        const btnTrigger = document.getElementById('btn-abrir-extrator-geral');
        const badge = document.getElementById('badge-count-geral');

        if (badge) badge.textContent = String(totalProntas > 0 ? totalProntas : totalGrupos);
        if (btnTrigger) {
            btnTrigger.classList.toggle('has-items', totalGrupos > 0);
            btnTrigger.title = totalGrupos > 0
                ? `Peças Gerais: ${totalProntas} pronta(s) de ${totalGrupos} marcada(s). Clique para gerenciar, exportar ou vincular.`
                : 'Abrir Peças Gerais do Processo (nenhuma peça marcada ainda)';
        }

        if (typeof window.atualizarVisibilidadeBotaoExportar === 'function') {
            window.atualizarVisibilidadeBotaoExportar();
        }
    }

    function _avaliarStatusNoTopico(topico, chavePeca) {
        if (!topico) return 'sem_topico';
        const chaveNorm = _normalizarChave(chavePeca);
        const temProprio = Array.isArray(topico.marcosExtracao)
            && topico.marcosExtracao.some(m => _gerarChave(m.docTipo, m.polo) === chaveNorm);
        if (temProprio) return 'proprio';
        const temVinculo = Array.isArray(topico.vinculosGerais)
            && topico.vinculosGerais.some(v => _normalizarChave(v) === chaveNorm);
        return temVinculo ? 'vinculado' : 'disponivel';
    }

    /**
     * Contabiliza separadamente peças exportáveis (todas marcadas) e vinculáveis (apenas status === 'disponivel'),
     * evitando habilitar "Vincular" para peças que já pertencem ou têm marcação própria no tópico ativo.
     */
    function _atualizarBotoesRodape() {
        const marcadas = Array.from(document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked'));
        const qtdExportaveis = marcadas.length;
        const qtdVinculaveis = marcadas.filter(chk => chk.dataset.statusTopico === 'disponivel').length;
        const topicoAtivo = _obterTopicoAtivo();

        const btnExportar = document.getElementById('btn-exportar-geral-txt');
        const btnVincular = document.getElementById('btn-incorporar-geral-topico');
        const lblVincular = document.getElementById('btn-incorporar-geral-label');

        if (btnExportar) {
            btnExportar.disabled = qtdExportaveis === 0;
            btnExportar.textContent = qtdExportaveis > 0
                ? `📥 Exportar Peças Gerais (${qtdExportaveis})`
                : '📥 Exportar Peças Gerais (.txt)';
        }

        if (btnVincular) {
            btnVincular.disabled = qtdVinculaveis === 0 || !topicoAtivo;
            if (!topicoAtivo) {
                btnVincular.title = 'Crie e selecione uma análise de embargo para vincular peças';
            } else if (qtdExportaveis > 0 && qtdVinculaveis === 0) {
                btnVincular.title = 'As peças marcadas já estão vinculadas ou possuem marcação própria neste tópico (mas podem ser exportadas pelo botão ao lado)';
            } else {
                btnVincular.title = `Vincula ${qtdVinculaveis} peça(s) em "${topicoAtivo.nome}" (vínculo vivo com Peças Gerais)`;
            }
        }

        if (lblVincular) {
            if (!topicoAtivo) {
                lblVincular.textContent = 'Vincular (Sem tópico ativo)';
            } else {
                const nomeCurto = topicoAtivo.nome.length > 22
                    ? topicoAtivo.nome.slice(0, 22) + '…'
                    : topicoAtivo.nome;
                lblVincular.textContent = qtdVinculaveis > 0
                    ? `Vincular (${qtdVinculaveis}) em "${nomeCurto}"`
                    : `Vincular em "${nomeCurto}"`;
            }
        }
    }

    function _registrarEventosListaUmaVez() {
        if (_eventosModalRegistrados) return;
        const listEl = document.getElementById('extrator-geral-list');
        if (!listEl) return;

        listEl.addEventListener('change', (e) => {
            if (e.target.classList.contains('geral-peca-chk')) {
                _atualizarBotoesRodape();
            }
        });

        listEl.addEventListener('click', (e) => {
            const btnAuto = e.target.closest('[data-geral-action="toggle-auto"]');
            if (btnAuto) {
                e.preventDefault();
                e.stopPropagation();
                toggleAutoVincular(btnAuto.dataset.pecaChave);
                return;
            }

            const btnBorracha = e.target.closest('[data-geral-action="borracha"]');
            if (btnBorracha) {
                e.preventDefault();
                e.stopPropagation();
                if (window.ExportManager && typeof ExportManager.abrirModalFiltro === 'function') {
                    const chaveFiltro = btnBorracha.dataset.pecaChave || btnBorracha.dataset.docTipo;
                    ExportManager.abrirModalFiltro(
                        chaveFiltro,
                        btnBorracha.dataset.docNome,
                        { onAfterSave: () => renderizarListaModal() }
                    );
                }
                return;
            }

            const btnEncerrar = e.target.closest('[data-geral-action="encerrar-trecho"]');
            if (btnEncerrar) {
                e.preventDefault();
                e.stopPropagation();
                encerrarContinuacao(btnEncerrar.dataset.pecaChave, btnEncerrar.dataset.segmento);
                return;
            }

            const btnDel = e.target.closest('[data-geral-action="excluir-marco"]');
            if (btnDel) {
                e.preventDefault();
                e.stopPropagation();
                const seg = btnDel.dataset.segmento ? parseInt(btnDel.dataset.segmento, 10) : null;
                const ordem = btnDel.dataset.ordem ? parseInt(btnDel.dataset.ordem, 10) : null;
                solicitarExclusaoMarco(
                    btnDel.dataset.docTipo,
                    btnDel.dataset.polo || 'Comum',
                    btnDel.dataset.fronteira,
                    btnDel,
                    seg,
                    ordem
                );
            }
        });

        _eventosModalRegistrados = true;
    }

    function toggleAutoVincular(chavePeca) {
        if (!chavePeca) return;
        const chaveNorm = _normalizarChave(chavePeca);
        if (_autoVincularSet.has(chaveNorm)) {
            _autoVincularSet.delete(chaveNorm);
            exibirToast('Auto-vínculo em novos tópicos de embargo desativado para esta peça.', 'info');
        } else {
            _autoVincularSet.add(chaveNorm);
            exibirToast('Auto-vínculo ativado: novos tópicos de embargo já nascerão ligados a esta peça!', 'sucesso');
        }
        renderizarListaModal();
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

    function _limparConfirmacoesExclusao() {
        document.querySelectorAll('#extrator-geral-list .is-confirming-delete').forEach(el => {
            delete el.dataset.confirming;
            el.classList.remove('is-confirming-delete');
        });
    }

    function solicitarExclusaoMarco(docTipo, polo, fronteira, btnEl, segmento = null, ordemVisual = null) {
        const poloNorm = _normalizarPolo(polo);
        const chavePeca = _gerarChave(docTipo, poloNorm);
        const fronteiraLabel = fronteira === 'inicio' ? 'INÍCIO' : 'FIM';
        const segNum = Number.isInteger(segmento) ? segmento : 1;
        const trechoLabel = Number.isInteger(ordemVisual) ? ` do Trecho ${ordemVisual}` : '';
        const chaveConfirm = `${chavePeca}::${segNum}::${fronteira}`;

        if (btnEl.dataset.confirming === chaveConfirm) {
            clearTimeout(_confirmacaoTimer);
            _marcosGerais = _marcosGerais.filter(
                m => !(m.docTipo === docTipo && _normalizarPolo(m.polo) === poloNorm && (m.segmento || 1) === segNum && m.fronteira === fronteira)
            );
            if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
                JurisPecas.normalizarContinua(_marcosGerais, chavePeca);
            }
            limparSugestaoSeCorresponder(GENERAL_ID, docTipo, poloNorm);

            const aindaExisteNoGeral = _marcosGerais.some(
                m => _gerarChave(m.docTipo, m.polo) === chavePeca
            );
            if (!aindaExisteNoGeral) {
                _autoVincularSet.delete(chavePeca);
                if (typeof topicos !== 'undefined' && Array.isArray(topicos)) {
                    topicos.forEach(t => {
                        if (Array.isArray(t.vinculosGerais)) {
                            t.vinculosGerais = t.vinculosGerais.filter(v => _normalizarChave(v) !== chavePeca);
                        }
                    });
                }
            }

            exibirToast(`Marco de ${fronteiraLabel}${trechoLabel} removido de Peças Gerais.`, 'sucesso');
            atualizarIndicadoresUI();
            renderizarListaModal();
            if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
            if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
            if (window.PecaContextManager) window.PecaContextManager.reconciliarEmbargosComAlfinete();
            if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();

            if (window.ExportManager) {
                if (typeof ExportManager.atualizarPainelExportacao === 'function') {
                    ExportManager.atualizarPainelExportacao();
                } else {
                    const hubModal = document.getElementById('modal-exportacao-avancada');
                    if (hubModal && hubModal.style.display !== 'none') {
                        ExportManager.abrirPainelExportacao();
                    }
                }
            }
            return;
        }

        _limparConfirmacoesExclusao();
        btnEl.dataset.confirming = chaveConfirm;
        btnEl.classList.add('is-confirming-delete');
        const qtdVinculados = contarVinculos(chavePeca);
        const avisoVinculos = qtdVinculados > 0 ? ` (vinculada a ${qtdVinculados} tópico(s)!)` : '';
        exibirToast(`Clique novamente no alfinete para confirmar a exclusão do ${fronteiraLabel}${trechoLabel}${avisoVinculos}.`, 'aviso');

        clearTimeout(_confirmacaoTimer);
        _confirmacaoTimer = setTimeout(() => {
            if (document.body.contains(btnEl)) {
                delete btnEl.dataset.confirming;
                btnEl.classList.remove('is-confirming-delete');
            }
        }, 3500);
    }

    function renderizarListaModal() {
        const listEl = document.getElementById('extrator-geral-list');
        const bannerEl = document.getElementById('extrator-geral-topic-context');
        if (!listEl) return;

        const topicoAtivo = _obterTopicoAtivo();

        if (bannerEl) {
            bannerEl.innerHTML = topicoAtivo
                ? `<strong>Análise de Embargo Ativa:</strong> ${_escapar(topicoAtivo.nome)}.<br>Peças vinculadas mantêm <strong>ligação viva</strong> com Peças Gerais: qualquer ajuste aqui reflete automaticamente em todos os tópicos vinculados.`
                : `<strong>Modo Independente (Sem tópico ativo):</strong> Gerencie e exporte a Decisão Embargada, Embargos e peças de confronto em <code>.txt</code>. Ao criar uma análise, você poderá vinculá-las em 1 clique.`;
        }

        const pecas = obterPecasAgrupadas();

        if (pecas.length === 0) {
            listEl.innerHTML = `
                <div class="extrator-geral-empty">
                    <span>Nenhuma peça marcada em <strong>Peças Gerais</strong> ainda.</span>
                    <span style="font-size: 0.76rem; color: #64748b;">Use o botão <strong>Alfinete</strong> no PDF e selecione <strong>"Peças Gerais (Processo)"</strong> para demarcar a Decisão Embargada, Embargos ou peças de confronto reutilizáveis em múltiplos vícios.</span>
                    <button type="button" class="btn-geral-marcar-pdf" onclick="GeneralPinsManager.iniciarMarcacaoDireta()">📍 Marcar Peça no PDF Agora</button>
                </div>`;
            _atualizarBotoesRodape();
            return;
        }

        const fmtPag = (p) => (window.PdfEngine && typeof PdfEngine.getDisplayLabel === 'function')
            ? PdfEngine.getDisplayLabel(p)
            : p;
        const formatarFolha = (marco) => marco ? `fl. ${fmtPag(marco.pagina)}` : '—';

        const svgPin = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M16 11.78L20.24 16H13v6l-1 2-1-2v-6H3.76L8 11.78V4h1V2h6v2h1v7.78z"></path></svg>`;
        const svgEraser = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>`;

        listEl.innerHTML = pecas.map(peca => {
            const podeSelecionar = peca.completa && !peca.invalida;
            const statusTopico = topicoAtivo ? _avaliarStatusNoTopico(topicoAtivo, peca.chave) : 'sem_topico';
            const qtdVinculos = contarVinculos(peca.chave);
            const isAuto = _autoVincularSet.has(peca.chave);
            // Corrigida a ordem dos argumentos (chave composta primeiro, docTipo fallback depois)
            const hasRegraFiltro = Boolean(window.ExportManager?.temRegraFiltro?.(peca.chave, peca.docTipo));

            let statusPill = '';
            if (peca.invalida) {
                statusPill = `<span class="extrator-geral-status-pill extrator-geral-status-pill--incomplete" title="${_escapar(peca.motivoInvalida)}">⚠️ Fora do PDF atual</span>`;
            } else if (peca.aguardandoContinuacao) {
                statusPill = `<span class="extrator-geral-status-pill extrator-geral-status-pill--conflict">🟡 Aguardando continuação</span>`;
            } else if (!peca.completa) {
                statusPill = `<span class="extrator-geral-status-pill extrator-geral-status-pill--incomplete">⚠️ Trecho incompleto</span>`;
            } else if (statusTopico === 'vinculado') {
                statusPill = `<span class="extrator-geral-status-pill extrator-geral-status-pill--linked">🔗 Vinculada ao tópico</span>`;
            } else if (statusTopico === 'proprio') {
                statusPill = `<span class="extrator-geral-status-pill extrator-geral-status-pill--conflict">📌 Tópico usa marcação própria</span>`;
            }

            const textoBaseFolhas = (window.JurisPecas && typeof JurisPecas.formatarResumoFolhas === 'function')
                ? JurisPecas.formatarResumoFolhas(peca, fmtPag)
                : `Início: ${formatarFolha(peca.inicio)} | Fim: ${formatarFolha(peca.fim)}`;
            const resumoFolhas = peca.invalida
                ? peca.motivoInvalida
                : `${textoBaseFolhas}${qtdVinculos > 0 ? ` · Usada em ${qtdVinculos} tópico(s)` : ''}`;

            const chaveAttr = _escapar(peca.chave);
            const docTipoAttr = _escapar(peca.docTipo);
            const poloAttr = _escapar(peca.polo);
            const docNomeAttr = _escapar(peca.nome);

            const preMarcar = podeSelecionar && (statusTopico === 'disponivel' || statusTopico === 'sem_topico');
            const checkedAttr = preMarcar ? 'checked' : '';

            const botoesFixos = `
                <button type="button" class="btn-geral-auto-link ${isAuto ? 'is-active' : ''}"
                        data-geral-action="toggle-auto" data-peca-chave="${chaveAttr}"
                        aria-pressed="${isAuto ? 'true' : 'false'}"
                        title="${isAuto ? 'Auto-vínculo ATIVO: novos tópicos de embargo já nascem ligados a esta peça' : 'Ativar auto-vínculo desta peça em todo novo tópico criado'}">
                    ⚡ Auto
                </button>
                <button type="button" class="pin-eraser-btn ${hasRegraFiltro ? 'is-active' : ''}"
                        data-geral-action="borracha" data-doc-tipo="${docTipoAttr}" data-peca-chave="${chaveAttr}" data-doc-nome="${docNomeAttr}"
                        title="Borracha Inteligente (LGPD / Cabeçalhos repetidos)">
                    ${svgEraser}
                </button>`;

            // Caso padrão (1 trecho sem continuação): layout 100% preservado
            if (!peca.temMultiplosTrechos) {
                const seg = peca.trechos?.[0] || { segmento: 1, inicio: peca.inicio, fim: peca.fim };
                const flIniSeg = _escapar(formatarFolha(seg.inicio));
                const flFimSeg = _escapar(formatarFolha(seg.fim));
                return `
                <label class="extrator-geral-card ${podeSelecionar ? '' : 'is-incomplete'}">
                    <input type="checkbox" class="geral-peca-chk" value="${chaveAttr}" data-status-topico="${statusTopico}" ${podeSelecionar ? checkedAttr : 'disabled'}>
                    <div class="extrator-geral-card-info">
                        <div class="extrator-geral-card-title">
                            <span>${docNomeAttr}</span>
                            ${statusPill}
                        </div>
                        <span class="extrator-geral-card-meta">${_escapar(resumoFolhas)}</span>
                    </div>
                    <div class="export-pin-controls">
                        ${botoesFixos}
                        <button type="button" class="pin-action-btn ${seg.inicio ? 'pin-start-active' : 'pin-missing'}"
                                data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-polo="${poloAttr}" data-fronteira="inicio" data-segmento="${seg.segmento}"
                                title="${seg.inicio ? `Excluir marco de INÍCIO (${flIniSeg})` : 'Marco de INÍCIO não definido'}"
                                ${seg.inicio ? '' : 'disabled'}>
                            ${svgPin}
                        </button>
                        <button type="button" class="pin-action-btn ${seg.fim ? 'pin-end-active' : 'pin-missing'}"
                                data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-polo="${poloAttr}" data-fronteira="fim" data-segmento="${seg.segmento}"
                                title="${seg.fim ? `Excluir marco de FIM (${flFimSeg})` : 'Marco de FIM não definido'}"
                                ${seg.fim ? '' : 'disabled'}>
                            ${svgPin}
                        </button>
                    </div>
                </label>`;
            }

            // Caso multi-trecho (2+ trechos ou pausa aberta): sub-linhas compactas fora do <label>
            const subLinhasHtml = (peca.trechos || []).map(t => {
                const isEmPausaAberta = t.ehUltimo && t.continua;
                const rowClass = !t.completo ? 'is-incomplete' : (isEmPausaAberta ? 'is-paused' : '');
                const badgeTrecho = !t.completo
                    ? `<span class="export-segment-status export-segment-status--missing">${!t.inicio ? 'Falta Início' : 'Falta Fim'}</span>`
                    : (isEmPausaAberta ? `<span class="export-segment-status export-segment-status--paused">Em pausa</span>` : '');
                const btnEncerrar = isEmPausaAberta
                    ? `<button type="button" class="btn-encerrar-trecho" data-geral-action="encerrar-trecho" data-peca-chave="${chaveAttr}" data-segmento="${t.segmento}" title="Encerrar esta peça aqui sem adicionar mais trechos">✓ Encerrar</button>`
                    : '';
                const flIniSeg = _escapar(formatarFolha(t.inicio));
                const flFimSeg = _escapar(formatarFolha(t.fim));

                return `
                <div class="export-segment-row ${rowClass}">
                    <div class="export-segment-meta">
                        <span class="export-segment-tag">Trecho ${t.ordem}</span>
                        <span>${flIniSeg} a ${flFimSeg}</span>
                        ${badgeTrecho}
                    </div>
                    <div class="export-segment-controls">
                        ${btnEncerrar}
                        <button type="button" class="pin-action-btn pin-action-btn--sm ${t.inicio ? 'pin-start-active' : 'pin-missing'}"
                                data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-polo="${poloAttr}" data-fronteira="inicio" data-segmento="${t.segmento}" data-ordem="${t.ordem}"
                                title="${t.inicio ? `Excluir Início do Trecho ${t.ordem} (${flIniSeg})` : 'Falta Início'}"
                                ${t.inicio ? '' : 'disabled'}>
                            ${svgPin}
                        </button>
                        <button type="button" class="pin-action-btn pin-action-btn--sm ${t.fim ? 'pin-end-active' : 'pin-missing'}"
                                data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-polo="${poloAttr}" data-fronteira="fim" data-segmento="${t.segmento}" data-ordem="${t.ordem}"
                                title="${t.fim ? `Excluir Fim do Trecho ${t.ordem} (${flFimSeg})` : 'Falta Fim'}"
                                ${t.fim ? '' : 'disabled'}>
                            ${svgPin}
                        </button>
                    </div>
                </div>`;
            }).join('');

            return `
            <div class="extrator-geral-card extrator-geral-card--multi ${podeSelecionar ? '' : 'is-incomplete'}">
                <div class="export-card-main-row">
                    <label class="export-card-main-label">
                        <input type="checkbox" class="geral-peca-chk" value="${chaveAttr}" data-status-topico="${statusTopico}" ${podeSelecionar ? checkedAttr : 'disabled'}>
                        <div class="extrator-geral-card-info">
                            <div class="extrator-geral-card-title">
                                <span>${docNomeAttr}</span>
                                ${statusPill}
                            </div>
                            <span class="extrator-geral-card-meta">${_escapar(resumoFolhas)}</span>
                        </div>
                    </label>
                    <div class="export-pin-controls">
                        ${botoesFixos}
                    </div>
                </div>
                <div class="export-segments-list">${subLinhasHtml}</div>
            </div>`;
        }).join('');

        _atualizarBotoesRodape();
    }

    function abrirModal() {
        _registrarEventosListaUmaVez();
        renderizarListaModal();

        const backdrop = document.getElementById('extrator-geral-backdrop');
        const modal = document.getElementById('modal-extrator-geral');
        if (!modal) return;

        modal.style.display = 'flex';

        if (window.JurisBackdrop && backdrop) {
            JurisBackdrop.open({
                id: 'extrator-geral',
                backdropEl: backdrop,
                modalEl: modal,
                displayMode: 'legacy',
                visibleClass: 'is-visible',
                closeOnBackdropClick: true,
                closeOnEsc: true,
                onClose: ({ force } = {}) => fecharModal({ force })
            });
        } else if (backdrop) {
            backdrop.style.display = 'block';
            requestAnimationFrame(() => backdrop.classList.add('is-visible'));
        }
    }

    function fecharModal(options = {}) {
        const force = Boolean(options && options.force);
        clearTimeout(_confirmacaoTimer);
        const backdrop = document.getElementById('extrator-geral-backdrop');
        const modal = document.getElementById('modal-extrator-geral');
        if (modal) modal.style.display = 'none';

        if (window.JurisBackdrop && JurisBackdrop.isOpen('extrator-geral')) {
            JurisBackdrop.close('extrator-geral', { restoreFocus: !force });
        } else if (backdrop) {
            backdrop.classList.remove('is-visible');
            backdrop.style.display = 'none';
        }
    }

    function iniciarMarcacaoDireta() {
        fecharModal({ force: true });
        if (window.ExportManager && typeof ExportManager.fecharPainelExportacao === 'function') {
            ExportManager.fecharPainelExportacao({ force: true });
        }
        _forcarDestinoGeral = true;
        if (typeof trocarAba === 'function') trocarAba('leitura');
        requestAnimationFrame(() => {
            if (typeof window.iniciarMarcadorExtracao === 'function') {
                window.iniciarMarcadorExtracao();
            }
        });
    }

    function selecionarTodas(marcar) {
        document.querySelectorAll('#extrator-geral-list .geral-peca-chk:not(:disabled)').forEach(chk => {
            chk.checked = Boolean(marcar);
        });
        _atualizarBotoesRodape();
    }

    function vincularNoTopicoAtivo() {
        const topicoAtivo = _obterTopicoAtivo();
        if (!topicoAtivo) {
            exibirToast('Selecione ou crie uma análise de embargo antes de vincular.', 'aviso');
            return;
        }

        // Vincula apenas checkboxes marcadas que estejam efetivamente disponíveis no tópico
        const chavesDisponiveis = Array.from(
            document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked[data-status-topico="disponivel"]')
        ).map(chk => _normalizarChave(chk.value));

        if (chavesDisponiveis.length === 0) {
            exibirToast('Nenhuma nova peça disponível selecionada para vincular.', 'aviso');
            return;
        }

        if (!Array.isArray(topicoAtivo.vinculosGerais)) topicoAtivo.vinculosGerais = [];
        const mapaPecas = new Map(obterPecasAgrupadas().map(p => [p.chave, p]));
        const existentesNorm = new Set(topicoAtivo.vinculosGerais.map(v => _normalizarChave(v)));
        let vinculadas = 0;

        chavesDisponiveis.forEach(chave => {
            const peca = mapaPecas.get(chave);
            if (!peca || !peca.completa || peca.invalida) return;
            if (!existentesNorm.has(chave)) {
                topicoAtivo.vinculosGerais.push(chave);
                existentesNorm.add(chave);
                vinculadas++;
            }
        });

        if (vinculadas === 0) return;

        fecharModal();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();

        if (window.ExportManager) {
            const atualizadoInPlace = typeof ExportManager.atualizarPainelExportacao === 'function'
                && ExportManager.atualizarPainelExportacao();
            if (!atualizadoInPlace && typeof ExportManager.abrirPainelExportacao === 'function') {
                ExportManager.abrirPainelExportacao();
            }
        }
        atualizarIndicadoresUI();

        exibirToast(`${vinculadas} peça(s) vinculada(s) a "${topicoAtivo.nome}" (ligação viva com Peças Gerais).`, 'sucesso');
    }

    function desvincularDoTopico(topicoId, chaveOuDocTipo, poloOpcional = null) {
        if (typeof topicos === 'undefined') return;
        const topico = topicos.find(t => t.id === topicoId);
        if (!topico || !Array.isArray(topico.vinculosGerais)) return;

        const chaveAlvo = _normalizarChave(chaveOuDocTipo, poloOpcional);
        topico.vinculosGerais = topico.vinculosGerais.filter(v => _normalizarChave(v) !== chaveAlvo);

        exibirToast('Peça desvinculada deste tópico (permanece salva em Peças Gerais).', 'sucesso');
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
        if (window.ExportManager) {
            if (typeof ExportManager.atualizarPainelExportacao === 'function') {
                ExportManager.atualizarPainelExportacao();
            } else if (typeof ExportManager.abrirPainelExportacao === 'function') {
                ExportManager.abrirPainelExportacao();
            }
        }
    }

    async function exportarPecasSelecionadas() {
        const chavesSelecionadas = Array.from(
            document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked')
        ).map(chk => _normalizarChave(chk.value));

        if (chavesSelecionadas.length === 0) {
            exibirToast('Selecione ao menos uma peça pronta para exportar.', 'aviso');
            return;
        }

        if (!window.ExportManager || typeof ExportManager.gerarExportacaoGeral !== 'function') {
            exibirToast('Motor de exportação indisponível.', 'erro');
            return;
        }

        fecharModal();
        await ExportManager.gerarExportacaoGeral(chavesSelecionadas);
    }

    return {
        GENERAL_ID,
        VIRTUAL_TOPIC,
        getMarcos,
        setMarcos,
        getAutoVincular,
        setAutoVincular,
        obterVinculosIniciaisParaNovoTopico,
        contarVinculos,
        reset,
        salvarMarco,
        registrarUltimoMarcoSalvo,
        limparSugestaoSeCorresponder,
        consumirSugestaoProximaMarcacao,
        encerrarContinuacao,
        obterPecasAgrupadas,
        atualizarIndicadoresUI,
        renderizarListaModal,
        toggleAutoVincular,
        abrirModal,
        fecharModal,
        iniciarMarcacaoDireta,
        selecionarTodas,
        vincularNoTopicoAtivo,
        desvincularDoTopico,
        exportarPecasSelecionadas
    };
})();
/* ================================================
   ed_general-pins-manager.js — v1.6.0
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
    let _ultimoMarcoPendente = null; // { destinoId, docTipo, docLabel, polo, proximaFronteira: 'fim' | 'inicio' }
    let _eventosModalRegistrados = false;
    let _confirmacaoTimer = null;
    let _modoAbertura = 'hub'; // 'processo' | 'hub'
    let _exportacaoIndividualEmCurso = false;

    function _formatarResumoFolhasSeguro(par, fmtPag) {
        if (window.JurisPecas && typeof JurisPecas.formatarResumoFolhas === 'function') {
            return JurisPecas.formatarResumoFolhas(par, fmtPag);
        }
        const fmt = typeof fmtPag === 'function' ? fmtPag : (p => String(p));
        const trechos = (Array.isArray(par?.trechos) && par.trechos.length > 0)
            ? par.trechos
            : (par?.inicio || par?.fim ? [{ inicio: par.inicio, fim: par.fim, completo: Boolean(par.inicio && par.fim) }] : []);
        if (trechos.length === 0) return '—';
        if (trechos.length === 1) {
            const t = trechos[0];
            const ini = t.inicio ? `fl. ${fmt(t.inicio.pagina)}` : '—';
            const fim = t.fim ? `fl. ${fmt(t.fim.pagina)}` : '—';
            return (t.inicio && t.fim) ? `${ini} a ${fim}` : `Início: ${ini} | Fim: ${fim}`;
        }
        const faixas = trechos.map(t => `fls. ${t.inicio ? fmt(t.inicio.pagina) : '?'}–${t.fim ? fmt(t.fim.pagina) : '?'}`);
        return `${trechos.length} trechos: ${faixas.join('; ')}`;
    }

    function _construirMapaPropriosTopico(topico) {
        const mapa = new Map();
        if (!topico || !Array.isArray(topico.marcosExtracao) || topico.marcosExtracao.length === 0) {
            return mapa;
        }
        if (!window.JurisPecas || typeof JurisPecas.agruparPares !== 'function') {
            return mapa;
        }
        JurisPecas.agruparPares(topico.marcosExtracao, _obterTotalPaginasPdf()).forEach(par => {
            const chave = par.chave || _gerarChave(par.docTipo, par.polo);
            mapa.set(chave, par);
        });
        return mapa;
    }

    function _definirEstadoExportandoUI(emAndamento, btnAtivo = null) {
        const listEl = document.getElementById('extrator-geral-list');
        if (listEl) {
            listEl.querySelectorAll('.btn-geral-download-single').forEach(btn => {
                const pronto = btn.dataset.ready === 'true';
                btn.disabled = emAndamento || !pronto;
                if (btn === btnAtivo) {
                    btn.classList.toggle('is-exporting', emAndamento);
                    btn.setAttribute('aria-busy', emAndamento ? 'true' : 'false');
                } else {
                    btn.classList.remove('is-exporting');
                    btn.setAttribute('aria-busy', 'false');
                }
            });
        }
        if (btnAtivo && !emAndamento) {
            btnAtivo.classList.remove('is-exporting');
            btnAtivo.setAttribute('aria-busy', 'false');
        }
        _atualizarBotoesRodape();
    }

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
        _ultimoMarcoPendente = null;
        _modoAbertura = 'hub';
        _exportacaoIndividualEmCurso = false;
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

    function _obterMarcosDoDestino(destinoId, listaTopicos = null) {
        if (!destinoId) return [];
        if (destinoId === GENERAL_ID) return _marcosGerais;
        const lista = Array.isArray(listaTopicos)
            ? listaTopicos
            : (typeof topicos !== 'undefined' && Array.isArray(topicos) ? topicos : []);
        return lista.find(t => t.id === destinoId)?.marcosExtracao || [];
    }

    function _obterEstadoPendenciaPeca(marcosDoDestino, docTipo, polo = 'Comum') {
        if (!docTipo || !window.JurisPecas) {
            return { temAbertoSemFim: false, aguardandoContinuacao: false };
        }
        const chaveAlvo = _gerarChave(docTipo, _normalizarPolo(polo));
        const par = JurisPecas.agruparPares(marcosDoDestino || []).find(p => p.chave === chaveAlvo);
        if (!par) {
            return { temAbertoSemFim: false, aguardandoContinuacao: false };
        }
        return {
            temAbertoSemFim: par.trechos.some(t => t.inicio && !t.fim),
            aguardandoContinuacao: Boolean(par.aguardandoContinuacao)
        };
    }

    function _estaPendenteNoEstado(pendencia, marcosDoDestino) {
        if (!pendencia) return false;
        const estado = _obterEstadoPendenciaPeca(marcosDoDestino, pendencia.docTipo, pendencia.polo);
        return (
            (pendencia.proximaFronteira === 'fim' && estado.temAbertoSemFim) ||
            (pendencia.proximaFronteira === 'inicio' && estado.aguardandoContinuacao)
        );
    }

    /**
     * Sugere 'fim' quando há um Marco de Início aberto sem Fim para (destinoId, docTipo, polo);
     * caso contrário, sugere 'inicio'. Reutilizável pela UI nos eventos change/input.
     */
    function sugerirFronteira(destinoId, docTipo, polo = 'Comum', listaTopicos = null) {
        if (!destinoId || !docTipo) return 'inicio';
        const marcosDoDestino = _obterMarcosDoDestino(destinoId, listaTopicos);
        const { temAbertoSemFim } = _obterEstadoPendenciaPeca(marcosDoDestino, docTipo, polo);
        return temAbertoSemFim ? 'fim' : 'inicio';
    }

    /**
     * Resolve destino, peça, polo e fronteira iniciais ao abrir o modal do Alfinete (ED).
     * @param {Array} listaTopicos
     * @param {string|null} [docTipoPagina=null] Chave de peça identificada na página clicada.
     * @param {string|null} [poloPagina=null] Polo identificado na página clicada (null se ambíguo).
     * @param {string|null} [docLabelPagina=null] Rótulo livre/customizado associado à peça da página clicada.
     */
    function consumirSugestaoProximaMarcacao(listaTopicos, docTipoPagina = null, poloPagina = null, docLabelPagina = null) {
        const topicosValidos = Array.isArray(listaTopicos) ? listaTopicos : [];
        const existeDestino = (id) => id === GENERAL_ID || topicosValidos.some(t => t.id === id);

        // Prioridade 1: fluxo explícito "+ Marcar no PDF" iniciado em Peças Gerais
        if (_forcarDestinoGeral) {
            _forcarDestinoGeral = false;
            const pendGeral = (
                _ultimoMarcoPendente &&
                _ultimoMarcoPendente.destinoId === GENERAL_ID &&
                _estaPendenteNoEstado(_ultimoMarcoPendente, _marcosGerais)
            ) ? _ultimoMarcoPendente : null;
            if (!pendGeral && _ultimoMarcoPendente && _ultimoMarcoPendente.destinoId === GENERAL_ID) {
                _ultimoMarcoPendente = null;
            }
            if (pendGeral) {
                return {
                    destinoId: GENERAL_ID,
                    docTipo: pendGeral.docTipo,
                    docLabel: pendGeral.docLabel,
                    polo: _normalizarPolo(pendGeral.polo),
                    fronteira: pendGeral.proximaFronteira,
                    origemSugestao: 'pendencia',
                    origemDestino: 'geral_forcado'
                };
            }
            const docGeral = docTipoPagina || null;
            const poloGeral = poloPagina ? _normalizarPolo(poloPagina) : null;
            return {
                destinoId: GENERAL_ID,
                docTipo: docGeral,
                docLabel: docGeral ? (docLabelPagina || null) : null,
                polo: poloGeral,
                fronteira: (docGeral && poloGeral) ? sugerirFronteira(GENERAL_ID, docGeral, poloGeral, topicosValidos) : 'inicio',
                origemSugestao: (docGeral && poloGeral) ? 'pagina' : 'padrao',
                origemDestino: 'geral_forcado'
            };
        }

        // Prioridade 2: continuidade imediata de um par aberto (Início aguardando Fim ou Fim Parcial aguardando Retomada)
        if (_ultimoMarcoPendente && existeDestino(_ultimoMarcoPendente.destinoId)) {
            const { destinoId, docTipo, docLabel, polo, proximaFronteira } = _ultimoMarcoPendente;
            const marcosDoDestino = _obterMarcosDoDestino(destinoId, topicosValidos);

            if (_estaPendenteNoEstado(_ultimoMarcoPendente, marcosDoDestino)) {
                return {
                    destinoId,
                    docTipo,
                    docLabel,
                    polo: _normalizarPolo(polo),
                    fronteira: proximaFronteira,
                    origemSugestao: 'pendencia',
                    origemDestino: 'pendencia'
                };
            }
            _ultimoMarcoPendente = null;
        }

        // Prioridade 3: nova marcação — aba mais à esquerda em Anotações (topicos[length - 1])
        const ultimoTopico = topicosValidos.length > 0 ? topicosValidos[topicosValidos.length - 1] : null;
        const destinoPadrao = ultimoTopico ? ultimoTopico.id : GENERAL_ID;
        const docTipoSugerido = docTipoPagina || null;
        const poloSugerido = poloPagina ? _normalizarPolo(poloPagina) : null;

        return {
            destinoId: destinoPadrao,
            docTipo: docTipoSugerido,
            docLabel: docTipoSugerido ? (docLabelPagina || null) : null,
            polo: poloSugerido,
            fronteira: (docTipoSugerido && poloSugerido) ? sugerirFronteira(destinoPadrao, docTipoSugerido, poloSugerido, topicosValidos) : 'inicio',
            origemSugestao: (docTipoSugerido && poloSugerido) ? 'pagina' : 'padrao',
            origemDestino: ultimoTopico ? 'ultimo_topico' : 'geral_fallback'
        };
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

        const favAuto = window.FavoritosPanelManager?.sincronizarComAlfinete
            ? window.FavoritosPanelManager.sincronizarComAlfinete(chaveAlvo, {
                forcarReativacao: true,
                atualizarUI: false
            })
            : null;

        const msgToast = aindaIncompleta
            ? 'Continuação encerrada. Complete os trechos pendentes para liberar a exportação.'
            : (favAuto && favAuto.acao === 'criado' && favAuto.item)
                ? `Continuação encerrada! "${favAuto.item.nome}" (fl. ${favAuto.item.rotulo}) incluído nos Favoritos ⭐.`
                : (favAuto && favAuto.acao === 'atualizado' && favAuto.item)
                    ? `Continuação encerrada! Favorito "${favAuto.item.nome}" atualizado para fl. ${favAuto.item.rotulo} ⭐.`
                    : 'Continuação encerrada: peça pronta para exportação.';
        exibirToast(msgToast, aindaIncompleta ? 'info' : 'sucesso');

        atualizarIndicadoresUI();

        const modalGeral = document.getElementById('modal-extrator-geral');
        if (modalGeral && modalGeral.style.display !== 'none') {
            renderizarListaModal({ preservarSelecao: true });
        }
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();

        const resRec = window.PecaContextManager
            ? window.PecaContextManager.reconciliarEmbargosComAlfinete({ docTipoFoco: marco.docTipo, poloFoco: marco.polo })
            : null;
        if (favAuto && (favAuto.acao === 'criado' || favAuto.acao === 'atualizado') && !resRec?.atualizouIntervalo) {
            window.FavoritosPanelManager?.atualizarBotaoEstrela?.();
        }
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
     * Contabiliza separadamente peças exportáveis (todas marcadas) e vinculáveis (avaliação live via _avaliarStatusNoTopico),
     * mantendo SSOT ciente de polo entre o rodapé e vincularNoTopicoAtivo().
     */
    function _atualizarBotoesRodape() {
        const marcadas = Array.from(document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked'));
        const qtdExportaveis = marcadas.length;
        const topicoAtivo = _obterTopicoAtivo();
        const qtdVinculaveis = topicoAtivo
            ? marcadas.filter(chk => _avaliarStatusNoTopico(topicoAtivo, chk.value) === 'disponivel').length
            : 0;
        const exportandoAgora = _exportacaoIndividualEmCurso || Boolean(window.ExportManager?.isExporting?.());

        const modalEl = document.getElementById('modal-extrator-geral');
        const btnExportar = document.getElementById('btn-exportar-geral-txt');
        const btnVincular = document.getElementById('btn-incorporar-geral-topico');
        const lblVincular = document.getElementById('btn-incorporar-geral-label');

        const focoEmExportacao = (_modoAbertura === 'processo') || !topicoAtivo || (qtdExportaveis > 0 && qtdVinculaveis === 0);
        if (modalEl) modalEl.classList.toggle('is-export-primary', focoEmExportacao);

        if (btnExportar) {
            btnExportar.disabled = exportandoAgora || qtdExportaveis === 0;
            btnExportar.setAttribute('aria-busy', exportandoAgora ? 'true' : 'false');
            btnExportar.textContent = exportandoAgora
                ? '⏳ Exportando Peças Gerais...'
                : (qtdExportaveis > 0
                    ? `📥 Exportar Peças Gerais (${qtdExportaveis})`
                    : '📥 Exportar Peças Gerais (.txt)');
            btnExportar.title = exportandoAgora
                ? 'Aguarde a conclusão da exportação atual'
                : (qtdExportaveis > 0
                    ? `Baixa o teor integral de ${qtdExportaveis} Peça(s) Geral(is) selecionada(s), sem recortes do tópico`
                    : 'Marque uma ou mais Peças Gerais prontas para baixar o teor integral');
        }

        if (btnVincular) {
            btnVincular.disabled = qtdVinculaveis === 0 || !topicoAtivo;
            if (!topicoAtivo) {
                btnVincular.title = 'Crie e selecione uma análise de embargo para vincular peças';
            } else if (qtdExportaveis > 0 && qtdVinculaveis === 0) {
                btnVincular.title = 'As peças marcadas já estão vinculadas ou possuem delimitação própria neste tópico (use "Exportar Peças Gerais" para baixar o teor integral)';
            } else {
                btnVincular.title = `Vincula ${qtdVinculaveis} peça(s) ainda não delimitadas em "${topicoAtivo.nome}"`;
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
            const btnDownloadSingle = e.target.closest('[data-geral-action="exportar-individual"]');
            if (btnDownloadSingle) {
                e.preventDefault();
                e.stopPropagation();
                exportarPecaIndividual(btnDownloadSingle.dataset.pecaChave, btnDownloadSingle);
                return;
            }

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
                        { onAfterSave: () => renderizarListaModal({ preservarSelecao: true }) }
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
        renderizarListaModal({ preservarSelecao: true });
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

            const favSync = window.FavoritosPanelManager?.sincronizarComAlfinete
                ? window.FavoritosPanelManager.sincronizarComAlfinete(chavePeca, {
                    removerSeAusente: true,
                    forcarReativacao: false,
                    atualizarUI: false
                })
                : null;

            const sufixoFav = (favSync && favSync.acao === 'removido')
                ? ' Marcador automático removido dos Favoritos.'
                : (favSync && favSync.acao === 'atualizado' && favSync.item)
                    ? ` Favorito atualizado para fl. ${favSync.item.rotulo}.`
                    : '';

            exibirToast(`Marco de ${fronteiraLabel}${trechoLabel} removido de Peças Gerais.${sufixoFav}`, 'sucesso');
            atualizarIndicadoresUI();
            renderizarListaModal({ preservarSelecao: true });
            if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
            if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();

            const resRecDel = window.PecaContextManager
                ? window.PecaContextManager.reconciliarEmbargosComAlfinete()
                : null;
            if (favSync && ['removido', 'desvinculado', 'atualizado'].includes(favSync.acao) && !resRecDel?.atualizouIntervalo) {
                window.FavoritosPanelManager?.atualizarBotaoEstrela?.();
            }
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

    function renderizarListaModal(opcoes = {}) {
        const opts = (opcoes && typeof opcoes === 'object') ? opcoes : {};
        const preservarSelecao = Boolean(opts.preservarSelecao);
        const listEl = document.getElementById('extrator-geral-list');
        const bannerEl = document.getElementById('extrator-geral-topic-context');
        if (!listEl) return;

        // Captura seleção exata (checked true/false) indexada por chave composta normalizada
        let selecaoAnterior = null;
        if (preservarSelecao) {
            selecaoAnterior = new Map();
            listEl.querySelectorAll('.geral-peca-chk:not(:disabled)').forEach(chk => {
                selecaoAnterior.set(_normalizarChave(chk.value), chk.checked);
            });
        }

        const topicoAtivo = _obterTopicoAtivo();

        if (bannerEl) {
            if (_modoAbertura === 'processo' || !topicoAtivo) {
                bannerEl.innerHTML = topicoAtivo
                    ? `<strong>Exportação de Peças Gerais (Teor Integral):</strong> O download feito aqui sempre utiliza as delimitações integrais definidas em <strong>Peças Gerais</strong>, independentemente dos recortes da análise <em>"${_escapar(topicoAtivo.nome)}"</em>.`
                    : `<strong>Modo Independente (Sem tópico ativo):</strong> Gerencie e exporte o teor integral da Decisão Embargada, Embargos e peças de confronto em <code>.txt</code>. Ao criar uma análise, você poderá vinculá-las em 1 clique.`;
            } else {
                bannerEl.innerHTML = `<strong>Análise de Embargo Ativa:</strong> ${_escapar(topicoAtivo.nome)}.<br>O download por este painel sempre exporta o <strong>teor integral das Peças Gerais</strong>. A vinculação ao tópico fica disponível apenas para peças ainda não delimitadas nele.`;
            }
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

        // Pré-agrupa os recortes próprios do tópico uma única vez por chave composta (O(M) em vez de O(N×M))
        const mapaPropriosTopico = _construirMapaPropriosTopico(topicoAtivo);
        const exportandoAgora = _exportacaoIndividualEmCurso || Boolean(window.ExportManager?.isExporting?.());

        const svgPin = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M16 11.78L20.24 16H13v6l-1 2-1-2v-6H3.76L8 11.78V4h1V2h6v2h1v7.78z"></path></svg>`;
        const svgEraser = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>`;
        const svgDownload = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`;

        listEl.innerHTML = pecas.map(peca => {
            const podeSelecionar = peca.completa && !peca.invalida;
            const chaveNorm = _normalizarChave(peca.chave);
            const statusTopico = topicoAtivo ? _avaliarStatusNoTopico(topicoAtivo, chaveNorm) : 'sem_topico';
            const qtdVinculos = contarVinculos(chaveNorm);
            const isAuto = _autoVincularSet.has(chaveNorm);
            // Preserva ordem ciente de polo (chave composta primeiro, docTipo fallback depois)
            const hasRegraFiltro = Boolean(window.ExportManager?.temRegraFiltro?.(peca.chave, peca.docTipo));

            const textoBaseFolhas = _formatarResumoFolhasSeguro(peca, fmtPag);
            const parProprio = statusTopico === 'proprio' ? mapaPropriosTopico.get(chaveNorm) : null;
            const resumoRecorteTopico = parProprio ? _formatarResumoFolhasSeguro(parProprio, fmtPag) : '';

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
                const detalheRecorte = resumoRecorteTopico ? ` (${resumoRecorteTopico})` : '';
                const tooltipLembrete = `Lembrete: o tópico ativo possui delimitação própria${detalheRecorte} e por isso não pode ser vinculada lá. Aqui, o download exporta o teor integral desta Peça Geral (${textoBaseFolhas}).`;
                statusPill = `<span class="extrator-geral-status-pill extrator-geral-status-pill--topic-override" title="${_escapar(tooltipLembrete)}">📌 Tópico usa marcação própria</span>`;
            }

            let metaHtml = '';
            if (peca.invalida) {
                metaHtml = _escapar(peca.motivoInvalida);
            } else if (statusTopico === 'proprio' && resumoRecorteTopico) {
                const sufixoUso = qtdVinculos > 0 ? ` · Usada em ${qtdVinculos} tópico(s)` : '';
                metaHtml = `<span class="extrator-geral-meta-integral">${_escapar(textoBaseFolhas)} (integral)</span><span class="extrator-geral-meta-recorte"> · Recorte no tópico: ${_escapar(resumoRecorteTopico)}${_escapar(sufixoUso)}</span>`;
            } else {
                const sufixoUso = qtdVinculos > 0 ? ` · Usada em ${qtdVinculos} tópico(s)` : '';
                metaHtml = `${_escapar(textoBaseFolhas)}${_escapar(sufixoUso)}`;
            }

            const chaveAttr = _escapar(peca.chave);
            const docTipoAttr = _escapar(peca.docTipo);
            const poloAttr = _escapar(peca.polo);
            const docNomeAttr = _escapar(peca.nome);

            // Pré-seleção uniforme para todas as peças prontas; preserva escolha manual em re-renders
            const marcada = podeSelecionar
                ? (selecaoAnterior && selecaoAnterior.has(chaveNorm)
                    ? selecaoAnterior.get(chaveNorm)
                    : true)
                : false;
            const checkedAttr = marcada ? 'checked' : '';

            const botoesFixos = `
                <button type="button" class="btn-geral-download-single"
                        data-geral-action="exportar-individual"
                        data-peca-chave="${chaveAttr}"
                        data-ready="${podeSelecionar ? 'true' : 'false'}"
                        aria-busy="false"
                        title="${podeSelecionar ? `Baixar teor integral desta Peça Geral (${_escapar(textoBaseFolhas)}) em .txt` : 'Complete os marcos de início e fim para baixar'}"
                        aria-label="Baixar teor integral de ${docNomeAttr}"
                        ${(podeSelecionar && !exportandoAgora) ? '' : 'disabled'}>
                    ${svgDownload}
                </button>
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

            let controlesDireita = botoesFixos;
            let blocoSegmentosHtml = '';

            if (!peca.temMultiplosTrechos) {
                const seg = peca.trechos?.[0] || { segmento: 1, inicio: peca.inicio, fim: peca.fim };
                const flIniSeg = _escapar(formatarFolha(seg.inicio));
                const flFimSeg = _escapar(formatarFolha(seg.fim));
                controlesDireita += `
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
                    </button>`;
            } else {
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

                blocoSegmentosHtml = `<div class="export-segments-list">${subLinhasHtml}</div>`;
            }

            // Template HTML5 válido unificado: <label> envolve apenas checkbox + textos; botões ficam fora do <label>
            return `
            <div class="extrator-geral-card ${peca.temMultiplosTrechos ? 'extrator-geral-card--multi' : ''} ${podeSelecionar ? '' : 'is-incomplete'}">
                <div class="export-card-main-row">
                    <label class="export-card-main-label">
                        <input type="checkbox" class="geral-peca-chk" value="${chaveAttr}" ${podeSelecionar ? checkedAttr : 'disabled'}>
                        <div class="extrator-geral-card-info">
                            <div class="extrator-geral-card-title">
                                <span>${docNomeAttr}</span>
                                ${statusPill}
                            </div>
                            <span class="extrator-geral-card-meta">${metaHtml}</span>
                        </div>
                    </label>
                    <div class="export-pin-controls">
                        ${controlesDireita}
                    </div>
                </div>
                ${blocoSegmentosHtml}
            </div>`;
        }).join('');

        _atualizarBotoesRodape();
    }

    function abrirModal(opcoes = {}) {
        const opts = (opcoes && !(opcoes instanceof Event) && typeof opcoes === 'object') ? opcoes : {};
        const abaAtual = document.body.dataset.activeTab || 'leitura';
        _modoAbertura = (opts.modo === 'processo' || opts.modo === 'hub')
            ? opts.modo
            : (abaAtual === 'leitura' ? 'processo' : 'hub');

        _registrarEventosListaUmaVez();
        renderizarListaModal({ preservarSelecao: false });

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
        const opts = (options && !(options instanceof Event) && typeof options === 'object') ? options : {};
        const restoreFocus = opts.restoreFocus !== undefined
            ? Boolean(opts.restoreFocus)
            : !Boolean(opts.force);
        clearTimeout(_confirmacaoTimer);
        _limparConfirmacoesExclusao();
        _modoAbertura = 'hub';

        const backdrop = document.getElementById('extrator-geral-backdrop');
        const modal = document.getElementById('modal-extrator-geral');
        if (modal) {
            modal.style.display = 'none';
            modal.classList.remove('is-export-primary');
        }

        if (window.JurisBackdrop && JurisBackdrop.isOpen('extrator-geral')) {
            JurisBackdrop.close('extrator-geral', { restoreFocus });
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

        const chavesDisponiveis = Array.from(
            document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked')
        )
            .map(chk => _normalizarChave(chk.value))
            .filter(chave => _avaliarStatusNoTopico(topicoAtivo, chave) === 'disponivel');

        if (chavesDisponiveis.length === 0) {
            exibirToast('Nenhuma peça disponível selecionada (peças já delimitadas ou vinculadas no tópico não podem ser vinculadas novamente).', 'aviso');
            return;
        }

        if (!Array.isArray(topicoAtivo.vinculosGerais)) topicoAtivo.vinculosGerais = [];
        const mapaPecas = new Map(obterPecasAgrupadas().map(p => [_normalizarChave(p.chave), p]));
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

        const hubEl = document.getElementById('modal-exportacao-avancada');
        const hubEstavaAberto = Boolean(
            (window.JurisBackdrop && window.JurisBackdrop.isOpen('export-avancado')) ||
            (hubEl && hubEl.style.display !== 'none' && hubEl.style.display !== '')
        );

        fecharModal({ force: hubEstavaAberto });
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();

        if (hubEstavaAberto && window.ExportManager) {
            if (typeof ExportManager.atualizarPainelExportacao === 'function') {
                ExportManager.atualizarPainelExportacao();
            } else if (typeof ExportManager.abrirPainelExportacao === 'function') {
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
        if (!window.ExportManager || typeof ExportManager.gerarExportacaoGeral !== 'function') {
            exibirToast('Motor de exportação indisponível.', 'erro');
            return;
        }
        if (_exportacaoIndividualEmCurso || (typeof ExportManager.isExporting === 'function' && ExportManager.isExporting())) {
            exibirToast('Uma exportação já está em andamento. Aguarde.', 'aviso');
            return;
        }
        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
            exibirToast('Carregue o PDF do processo para extrair as peças.', 'aviso');
            return;
        }

        const mapaPecas = new Map(obterPecasAgrupadas().map(p => [_normalizarChave(p.chave), p]));
        const chavesSelecionadas = Array.from(
            document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked')
        )
            .map(chk => _normalizarChave(chk.value))
            .filter(chave => {
                const p = mapaPecas.get(chave);
                return Boolean(p && p.completa && !p.invalida);
            });

        if (chavesSelecionadas.length === 0) {
            exibirToast('Selecione ao menos uma peça pronta para exportar.', 'aviso');
            return;
        }

        fecharModal({ force: true });
        await ExportManager.gerarExportacaoGeral(chavesSelecionadas);
    }

    async function exportarPecaIndividual(chavePeca, btnEl = null) {
        if (!chavePeca) return;
        if (!window.ExportManager || typeof ExportManager.gerarExportacaoGeral !== 'function') {
            exibirToast('Motor de exportação indisponível.', 'erro');
            return;
        }
        if (_exportacaoIndividualEmCurso || (typeof ExportManager.isExporting === 'function' && ExportManager.isExporting())) {
            exibirToast('Uma exportação já está em andamento. Aguarde.', 'aviso');
            return;
        }
        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
            exibirToast('Carregue o PDF do processo para extrair as peças.', 'aviso');
            return;
        }

        const chaveNorm = _normalizarChave(chavePeca);
        _exportacaoIndividualEmCurso = true;
        _definirEstadoExportandoUI(true, btnEl);
        try {
            await ExportManager.gerarExportacaoGeral([chaveNorm]);
        } finally {
            _exportacaoIndividualEmCurso = false;
            _definirEstadoExportandoUI(false, btnEl);
        }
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
        sugerirFronteira,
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
        exportarPecasSelecionadas,
        exportarPecaIndividual
    };
})();
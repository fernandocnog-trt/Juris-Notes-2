/* ================================================
   ai_general-pins-manager.js — v1.7.0 (Agravo de Instrumento)
   Repositório Geral de Peças Processuais (Aba Oculta)
   Modelo Referencial: topico.vinculosGerais[] -> metadata.marcosExtracaoGerais[]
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
    let _autoVincularSet = new Set();
    let _forcarDestinoGeral = false;
    let _ultimoMarcoPendente = null; // { destinoId, docTipo, docLabel, proximaFronteira: 'fim' | 'inicio' }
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
            mapa.set(par.docTipo, par);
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

    function _notificar(mensagem, tipo = 'info') {
        if (typeof exibirToast === 'function') {
            exibirToast(mensagem, tipo);
        }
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
            ? lista.filter(m => m && m.docTipo && m.fronteira).map(m => ({ ...m }))
            : [];
        atualizarIndicadoresUI();
    }

    function getAutoVincular() {
        return Array.from(_autoVincularSet);
    }

    function setAutoVincular(lista) {
        _autoVincularSet = new Set(Array.isArray(lista) ? lista.filter(Boolean) : []);
    }

    function obterVinculosIniciaisParaNovoTopico() {
        const existentes = new Set(_marcosGerais.map(m => m.docTipo));
        return Array.from(_autoVincularSet).filter(dt => existentes.has(dt));
    }

    function contarVinculos(docTipo, listaTopicos = null) {
        const lista = Array.isArray(listaTopicos) ? listaTopicos : (typeof topicos !== 'undefined' ? topicos : []);
        return lista.filter(t => {
            const temVinculo = Array.isArray(t.vinculosGerais) && t.vinculosGerais.includes(docTipo);
            if (!temVinculo) return false;
            const temProprio = Array.isArray(t.marcosExtracao) && t.marcosExtracao.some(m => m.docTipo === docTipo);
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
        const seg = (Number.isInteger(Number(payload.segmento)) && Number(payload.segmento) >= 1)
            ? Number(payload.segmento)
            : 1;
        const normalizado = { ...payload, segmento: seg };
        if (normalizado.fronteira !== 'fim' || !normalizado.continua) {
            delete normalizado.continua;
        }

        _marcosGerais = _marcosGerais.filter(
            m => !(m.docTipo === normalizado.docTipo && (m.segmento || 1) === seg && m.fronteira === normalizado.fronteira)
        );
        _marcosGerais.push(normalizado);

        // Garante invariante (Fix A2): `continua` só pode permanecer no fim de maior segmento
        if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
            JurisPecas.normalizarContinua(_marcosGerais, normalizado.docTipo);
        }

        atualizarIndicadoresUI();
        return Boolean(normalizado.continua);
    }

    function registrarUltimoMarcoSalvo(destinoId, docTipo, docLabel, fronteira, continua = false) {
        if (fronteira === 'inicio') {
            _ultimoMarcoPendente = { destinoId, docTipo, docLabel: docLabel || null, proximaFronteira: 'fim' };
        } else if (fronteira === 'fim' && continua) {
            _ultimoMarcoPendente = { destinoId, docTipo, docLabel: docLabel || null, proximaFronteira: 'inicio' };
        } else if (
            fronteira === 'fim' &&
            _ultimoMarcoPendente &&
            _ultimoMarcoPendente.destinoId === destinoId &&
            _ultimoMarcoPendente.docTipo === docTipo
        ) {
            _ultimoMarcoPendente = null;
        }
    }

    function limparSugestaoSeCorresponder(destinoId, docTipo) {
        if (
            _ultimoMarcoPendente &&
            _ultimoMarcoPendente.destinoId === destinoId &&
            _ultimoMarcoPendente.docTipo === docTipo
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

    function _obterEstadoPendenciaPeca(marcosDoDestino, docTipo) {
        if (!docTipo || !window.JurisPecas) {
            return { temAbertoSemFim: false, aguardandoContinuacao: false };
        }
        const par = JurisPecas.agruparPares(marcosDoDestino || []).find(p => p.docTipo === docTipo);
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
        const estado = _obterEstadoPendenciaPeca(marcosDoDestino, pendencia.docTipo);
        return (
            (pendencia.proximaFronteira === 'fim' && estado.temAbertoSemFim) ||
            (pendencia.proximaFronteira === 'inicio' && estado.aguardandoContinuacao)
        );
    }

    /**
     * Sugere 'fim' quando há um Marco de Início aberto sem Fim para (destinoId, docTipo);
     * caso contrário, sugere 'inicio'. Reutilizável pela UI nos eventos change/input.
     */
    function sugerirFronteira(destinoId, docTipo, listaTopicos = null) {
        if (!destinoId || !docTipo) return 'inicio';
        const marcosDoDestino = _obterMarcosDoDestino(destinoId, listaTopicos);
        const { temAbertoSemFim } = _obterEstadoPendenciaPeca(marcosDoDestino, docTipo);
        return temAbertoSemFim ? 'fim' : 'inicio';
    }

    /**
     * Resolve destino, peça e fronteira iniciais ao abrir o modal do Alfinete.
     * @param {Array} listaTopicos
     * @param {string|null} [docTipoPagina=null] Chave de peça identificada na página clicada.
     * @param {string|null} [docLabelPagina=null] Rótulo livre/customizado associado à peça da página clicada.
     */
    function consumirSugestaoProximaMarcacao(listaTopicos, docTipoPagina = null, docLabelPagina = null) {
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
                    fronteira: pendGeral.proximaFronteira,
                    origemSugestao: 'pendencia',
                    origemDestino: 'geral_forcado'
                };
            }
            const docGeral = docTipoPagina || null;
            return {
                destinoId: GENERAL_ID,
                docTipo: docGeral,
                docLabel: docGeral ? (docLabelPagina || null) : null,
                fronteira: sugerirFronteira(GENERAL_ID, docGeral, topicosValidos),
                origemSugestao: docGeral ? 'pagina' : 'padrao',
                origemDestino: 'geral_forcado'
            };
        }

        // Prioridade 2: continuidade imediata de um par aberto (Início aguardando Fim ou Fim Parcial aguardando Retomada)
        if (_ultimoMarcoPendente && existeDestino(_ultimoMarcoPendente.destinoId)) {
            const { destinoId, docTipo, docLabel, proximaFronteira } = _ultimoMarcoPendente;
            const marcosDoDestino = _obterMarcosDoDestino(destinoId, topicosValidos);

            if (_estaPendenteNoEstado(_ultimoMarcoPendente, marcosDoDestino)) {
                return {
                    destinoId,
                    docTipo,
                    docLabel,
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

        return {
            destinoId: destinoPadrao,
            docTipo: docTipoSugerido,
            docLabel: docTipoSugerido ? (docLabelPagina || null) : null,
            fronteira: sugerirFronteira(destinoPadrao, docTipoSugerido, topicosValidos),
            origemSugestao: docTipoSugerido ? 'pagina' : 'padrao',
            origemDestino: ultimoTopico ? 'ultimo_topico' : 'geral_fallback'
        };
    }

    function encerrarContinuacao(docTipo, segmento = null) {
        const fins = _marcosGerais.filter(m => m.docTipo === docTipo && m.fronteira === 'fim');
        if (fins.length === 0) return;

        const segParsed = (segmento !== null && segmento !== undefined && segmento !== '')
            ? parseInt(segmento, 10)
            : NaN;
        const segAlvo = Number.isInteger(segParsed)
            ? segParsed
            : Math.max(...fins.map(m => m.segmento || 1));

        const marco = fins.find(m => (m.segmento || 1) === segAlvo);
        if (!marco) return;

        delete marco.continua;
        if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
            JurisPecas.normalizarContinua(_marcosGerais, docTipo);
        }
        limparSugestaoSeCorresponder(GENERAL_ID, docTipo);

        const favAuto = window.FavoritosPanelManager?.sincronizarComAlfinete
            ? window.FavoritosPanelManager.sincronizarComAlfinete(docTipo, {
                forcarReativacao: true,
                atualizarUI: false
            })
            : null;

        const parAtualizado = window.JurisPecas
            ? JurisPecas.agruparPares(_marcosGerais).find(p => p.docTipo === docTipo)
            : null;
        const aindaIncompleta = Boolean(parAtualizado && !parAtualizado.completa);

        let msgToast;
        const tipoToast = aindaIncompleta ? 'info' : 'sucesso';
        if (aindaIncompleta) {
            msgToast = 'Continuação encerrada. Complete os trechos pendentes para liberar a exportação.';
        } else if (favAuto && favAuto.acao === 'criado' && favAuto.item) {
            msgToast = `Continuação encerrada! "${favAuto.item.nome}" (fl. ${favAuto.item.rotulo}) incluído nos Favoritos ⭐.`;
        } else if (favAuto && favAuto.acao === 'atualizado' && favAuto.item) {
            msgToast = `Continuação encerrada! Favorito "${favAuto.item.nome}" atualizado para fl. ${favAuto.item.rotulo} ⭐.`;
        } else {
            msgToast = 'Continuação encerrada: peça pronta para exportação.';
        }
        _notificar(msgToast, tipoToast);

        atualizarIndicadoresUI();

        const modalGeral = document.getElementById('modal-extrator-geral');
        if (modalGeral && modalGeral.style.display !== 'none') {
            renderizarListaModal({ preservarSelecao: true });
        }
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();

        const resRec = window.PecaContextManager
            ? window.PecaContextManager.reconciliarRecursosComAlfinete({ docTipoFoco: docTipo })
            : null;
        if (favAuto && (favAuto.acao === 'criado' || favAuto.acao === 'atualizado') && !resRec?.atualizouIntervalo) {
            window.FavoritosPanelManager?.atualizarBotaoEstrela?.();
        }
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();

        const hubModal = document.getElementById('modal-exportacao-avancada');
        if (hubModal && hubModal.style.display !== 'none' && window.ExportManager) {
            ExportManager.abrirPainelExportacao({ pularGuardrail: true });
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

    function _avaliarStatusNoTopico(topico, docTipo) {
        if (!topico) return 'sem_topico';
        const temProprio = Array.isArray(topico.marcosExtracao) && topico.marcosExtracao.some(m => m.docTipo === docTipo);
        if (temProprio) return 'proprio';
        const temVinculo = Array.isArray(topico.vinculosGerais) && topico.vinculosGerais.includes(docTipo);
        return temVinculo ? 'vinculado' : 'disponivel';
    }

    /**
     * Contabiliza separadamente peças exportáveis (todas marcadas) e vinculáveis (avaliação live via _avaliarStatusNoTopico),
     * mantendo SSOT entre o rodapé e vincularNoTopicoAtivo().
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
                btnVincular.title = 'Crie e selecione um tópico recursal para vincular peças';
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
                exportarPecaIndividual(btnDownloadSingle.dataset.docTipo, btnDownloadSingle);
                return;
            }

            const btnAuto = e.target.closest('[data-geral-action="toggle-auto"]');
            if (btnAuto) {
                e.preventDefault();
                e.stopPropagation();
                toggleAutoVincular(btnAuto.dataset.docTipo);
                return;
            }

            const btnBorracha = e.target.closest('[data-geral-action="borracha"]');
            if (btnBorracha) {
                e.preventDefault();
                e.stopPropagation();
                if (window.ExportManager && typeof ExportManager.abrirModalFiltro === 'function') {
                    ExportManager.abrirModalFiltro(
                        btnBorracha.dataset.docTipo,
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
                encerrarContinuacao(btnEncerrar.dataset.docTipo, btnEncerrar.dataset.segmento);
                return;
            }

            const btnDel = e.target.closest('[data-geral-action="excluir-marco"]');
            if (btnDel) {
                e.preventDefault();
                e.stopPropagation();
                const seg = btnDel.dataset.segmento ? parseInt(btnDel.dataset.segmento, 10) : null;
                const ordem = btnDel.dataset.ordem ? parseInt(btnDel.dataset.ordem, 10) : null;
                solicitarExclusaoMarco(btnDel.dataset.docTipo, btnDel.dataset.fronteira, btnDel, seg, ordem);
            }
        });

        _eventosModalRegistrados = true;
    }

    function toggleAutoVincular(docTipo) {
        if (!docTipo) return;
        if (_autoVincularSet.has(docTipo)) {
            _autoVincularSet.delete(docTipo);
            _notificar('Auto-vínculo em novos tópicos desativado para esta peça.', 'info');
        } else {
            _autoVincularSet.add(docTipo);
            _notificar('Auto-vínculo ativado: novos tópicos já nascerão ligados a esta peça!', 'sucesso');
        }
        renderizarListaModal({ preservarSelecao: true });
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
    }

    function _limparConfirmacoesExclusao(ignorarBtn = null) {
        document.querySelectorAll('#extrator-geral-list .pin-action-btn.is-confirming-delete').forEach(el => {
            if (el !== ignorarBtn) {
                delete el.dataset.confirming;
                el.classList.remove('is-confirming-delete');
            }
        });
    }

    function solicitarExclusaoMarco(docTipo, fronteira, btnEl, segmento = null, ordemVisual = null) {
        const fronteiraLabel = fronteira === 'inicio' ? 'INÍCIO' : 'FIM';
        const segNum = Number.isInteger(segmento) ? segmento : 1;
        const trechoLabel = Number.isInteger(ordemVisual) ? ` do Trecho ${ordemVisual}` : '';
        const chave = `${docTipo}::${segNum}::${fronteira}`;

        if (btnEl.dataset.confirming === chave) {
            clearTimeout(_confirmacaoTimer);
            _marcosGerais = _marcosGerais.filter(
                m => !(m.docTipo === docTipo && (m.segmento || 1) === segNum && m.fronteira === fronteira)
            );
            if (window.JurisPecas && typeof JurisPecas.normalizarContinua === 'function') {
                JurisPecas.normalizarContinua(_marcosGerais, docTipo);
            }
            limparSugestaoSeCorresponder(GENERAL_ID, docTipo);

            const aindaExisteNoGeral = _marcosGerais.some(m => m.docTipo === docTipo);
            if (!aindaExisteNoGeral) {
                _autoVincularSet.delete(docTipo);
                if (typeof topicos !== 'undefined' && Array.isArray(topicos)) {
                    topicos.forEach(t => {
                        if (Array.isArray(t.vinculosGerais)) {
                            t.vinculosGerais = t.vinculosGerais.filter(dt => dt !== docTipo);
                        }
                    });
                }
            }

            const favSync = window.FavoritosPanelManager?.sincronizarComAlfinete
                ? window.FavoritosPanelManager.sincronizarComAlfinete(docTipo, {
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

            _notificar(`Marco de ${fronteiraLabel}${trechoLabel} removido de Peças Gerais.${sufixoFav}`, 'sucesso');
            atualizarIndicadoresUI();
            renderizarListaModal({ preservarSelecao: true });
            if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
            if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();

            const resRecDel = window.PecaContextManager
                ? window.PecaContextManager.reconciliarRecursosComAlfinete()
                : null;
            if (favSync && ['removido', 'desvinculado', 'atualizado'].includes(favSync.acao) && !resRecDel?.atualizouIntervalo) {
                window.FavoritosPanelManager?.atualizarBotaoEstrela?.();
            }
            if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();

            const hubModal = document.getElementById('modal-exportacao-avancada');
            if (hubModal && hubModal.style.display !== 'none' && window.ExportManager) {
                ExportManager.abrirPainelExportacao({ pularGuardrail: true });
            }
            return;
        }

        _limparConfirmacoesExclusao(btnEl);
        btnEl.dataset.confirming = chave;
        btnEl.classList.add('is-confirming-delete');
        const qtdVinculados = contarVinculos(docTipo);
        const avisoVinculos = qtdVinculados > 0 ? ` (vinculada a ${qtdVinculados} tópico(s)!)` : '';
        _notificar(`Clique novamente no alfinete para confirmar a exclusão do ${fronteiraLabel}${trechoLabel}${avisoVinculos}.`, 'aviso');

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

        // Captura seleção exata (checked true/false) antes do rebuild quando acionado por ação interna
        let selecaoAnterior = null;
        if (preservarSelecao) {
            selecaoAnterior = new Map();
            listEl.querySelectorAll('.geral-peca-chk:not(:disabled)').forEach(chk => {
                selecaoAnterior.set(chk.value, chk.checked);
            });
        }

        const topicoAtivo = _obterTopicoAtivo();

        if (bannerEl) {
            if (_modoAbertura === 'processo' || !topicoAtivo) {
                bannerEl.innerHTML = topicoAtivo
                    ? `<strong>Exportação de Peças Gerais (Teor Integral):</strong> O download feito aqui sempre utiliza as delimitações integrais definidas em <strong>Peças Gerais</strong>, independentemente dos recortes do tópico <em>"${_escapar(topicoAtivo.nome)}"</em>.`
                    : `<strong>Modo Independente (Sem tópico ativo):</strong> Gerencie e exporte o teor integral das peças essenciais do processo em <code>.txt</code>. Ao criar um tópico, você poderá vinculá-las em 1 clique.`;
            } else {
                bannerEl.innerHTML = `<strong>Tópico Recursal Ativo:</strong> ${_escapar(topicoAtivo.nome)}.<br>O download por este painel sempre exporta o <strong>teor integral das Peças Gerais</strong>. A vinculação ao tópico fica disponível apenas para peças ainda não delimitadas nele.`;
            }
        }

        const pecas = obterPecasAgrupadas();

        if (pecas.length === 0) {
            listEl.innerHTML = `
                <div class="extrator-geral-empty">
                    <span>Nenhuma peça marcada em <strong>Peças Gerais</strong> ainda.</span>
                    <span style="font-size: 0.76rem; color: #64748b;">Use o botão <strong>Alfinete</strong> no PDF e selecione <strong>"Peças Gerais (Processo)"</strong> para demarcar peças reutilizáveis em múltiplos tópicos.</span>
                    <button type="button" class="btn-geral-marcar-pdf" onclick="GeneralPinsManager.iniciarMarcacaoDireta()">📍 Marcar Peça no PDF Agora</button>
                </div>`;
            _atualizarBotoesRodape();
            return;
        }

        const fmtPag = (p) => (window.PdfEngine && typeof PdfEngine.getDisplayLabel === 'function')
            ? PdfEngine.getDisplayLabel(p)
            : p;
        const formatarFolha = (marco) => marco ? `fl. ${fmtPag(marco.pagina)}` : '—';

        // Pré-agrupa os recortes próprios do tópico uma única vez (O(M) em vez de O(N×M))
        const mapaPropriosTopico = _construirMapaPropriosTopico(topicoAtivo);
        const exportandoAgora = _exportacaoIndividualEmCurso || Boolean(window.ExportManager?.isExporting?.());

        const svgPin = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M16 11.78L20.24 16H13v6l-1 2-1-2v-6H3.76L8 11.78V4h1V2h6v2h1v7.78z"></path></svg>`;
        const svgEraser = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>`;
        const svgDownload = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`;

        listEl.innerHTML = pecas.map(peca => {
            const podeSelecionar = peca.completa && !peca.invalida;
            const statusTopico = topicoAtivo ? _avaliarStatusNoTopico(topicoAtivo, peca.docTipo) : 'sem_topico';
            const qtdVinculos = contarVinculos(peca.docTipo);
            const isAuto = _autoVincularSet.has(peca.docTipo);
            const hasRegraFiltro = Boolean(window.ExportManager?.temRegraFiltro?.(peca.docTipo));

            const textoBaseFolhas = _formatarResumoFolhasSeguro(peca, fmtPag);
            const parProprio = statusTopico === 'proprio' ? mapaPropriosTopico.get(peca.docTipo) : null;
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

            const docTipoAttr = _escapar(peca.docTipo);
            const docNomeAttr = _escapar(peca.nome);

            // Pré-seleção uniforme para todas as peças prontas; preserva escolha manual em re-renders
            const marcada = podeSelecionar
                ? (selecaoAnterior && selecaoAnterior.has(peca.docTipo)
                    ? selecaoAnterior.get(peca.docTipo)
                    : true)
                : false;
            const checkedAttr = marcada ? 'checked' : '';

            const botoesFixos = `
                <button type="button" class="btn-geral-download-single"
                        data-geral-action="exportar-individual"
                        data-doc-tipo="${docTipoAttr}"
                        data-ready="${podeSelecionar ? 'true' : 'false'}"
                        aria-busy="false"
                        title="${podeSelecionar ? `Baixar teor integral desta Peça Geral (${_escapar(textoBaseFolhas)}) em .txt` : 'Complete os marcos de início e fim para baixar'}"
                        aria-label="Baixar teor integral de ${docNomeAttr}"
                        ${(podeSelecionar && !exportandoAgora) ? '' : 'disabled'}>
                    ${svgDownload}
                </button>
                <button type="button" class="btn-geral-auto-link ${isAuto ? 'is-active' : ''}"
                        data-geral-action="toggle-auto" data-doc-tipo="${docTipoAttr}"
                        aria-pressed="${isAuto ? 'true' : 'false'}"
                        title="${isAuto ? 'Auto-vínculo ATIVO: novos tópicos já nascem ligados a esta peça' : 'Ativar auto-vínculo desta peça em todo tópico novo criado'}">
                    ⚡ Auto
                </button>
                <button type="button" class="pin-eraser-btn ${hasRegraFiltro ? 'is-active' : ''}"
                        data-geral-action="borracha" data-doc-tipo="${docTipoAttr}" data-doc-nome="${docNomeAttr}"
                        title="Borracha Mágica (LGPD / Cabeçalhos repetidos)">
                    ${svgEraser}
                </button>`;

            let controlesDireita = botoesFixos;
            let blocoSegmentosHtml = '';

            if (!peca.temMultiplosTrechos) {
                const seg = peca.trechos?.[0] || { segmento: 1, inicio: peca.inicio, fim: peca.fim };
                const folhaInicioSeguro = _escapar(formatarFolha(seg.inicio));
                const folhaFimSeguro = _escapar(formatarFolha(seg.fim));
                controlesDireita += `
                    <button type="button" class="pin-action-btn ${seg.inicio ? 'pin-start-active' : 'pin-missing'}"
                            data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-fronteira="inicio" data-segmento="${seg.segmento}"
                            title="${seg.inicio ? `Excluir marco de INÍCIO (${folhaInicioSeguro})` : 'Marco de INÍCIO não definido'}"
                            ${seg.inicio ? '' : 'disabled'}>
                        ${svgPin}
                    </button>
                    <button type="button" class="pin-action-btn ${seg.fim ? 'pin-end-active' : 'pin-missing'}"
                            data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-fronteira="fim" data-segmento="${seg.segmento}"
                            title="${seg.fim ? `Excluir marco de FIM (${folhaFimSeguro})` : 'Marco de FIM não definido'}"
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
                        ? `<button type="button" class="btn-encerrar-trecho" data-geral-action="encerrar-trecho" data-doc-tipo="${docTipoAttr}" data-segmento="${t.segmento}" title="Encerrar esta peça aqui sem adicionar mais trechos">✓ Encerrar</button>`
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
                                    data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-fronteira="inicio" data-segmento="${t.segmento}" data-ordem="${t.ordem}"
                                    title="${t.inicio ? `Excluir Início do Trecho ${t.ordem} (${flIniSeg})` : 'Falta Início'}"
                                    ${t.inicio ? '' : 'disabled'}>
                                ${svgPin}
                            </button>
                            <button type="button" class="pin-action-btn pin-action-btn--sm ${t.fim ? 'pin-end-active' : 'pin-missing'}"
                                    data-geral-action="excluir-marco" data-doc-tipo="${docTipoAttr}" data-fronteira="fim" data-segmento="${t.segmento}" data-ordem="${t.ordem}"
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
                        <input type="checkbox" class="geral-peca-chk" value="${docTipoAttr}" ${podeSelecionar ? checkedAttr : 'disabled'}>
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

        const modal = document.getElementById('modal-extrator-geral');
        if (!modal) return;
        modal.style.display = 'flex';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'extrator-geral',
                backdropEl: '#extrator-geral-backdrop',
                modalEl: modal,
                initialFocus: () => modal?.querySelector('.geral-peca-chk:not(:disabled)')
                    || modal?.querySelector('.wizard-header__close-btn'),
                onClose: (ctx) => fecharModal(ctx)
            });
        } else {
            const backdrop = document.getElementById('extrator-geral-backdrop');
            if (backdrop) backdrop.style.display = 'block';
        }
    }

    function fecharModal(ctx = {}) {
        const safeCtx = (ctx && !(ctx instanceof Event) && typeof ctx === 'object') ? ctx : {};
        clearTimeout(_confirmacaoTimer);
        _confirmacaoTimer = null;
        _limparConfirmacoesExclusao();
        _modoAbertura = 'hub';

        const modal = document.getElementById('modal-extrator-geral');
        if (modal) {
            modal.style.display = 'none';
            modal.classList.remove('is-export-primary');
        }

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('extrator-geral', {
                restoreFocus: !safeCtx.force && safeCtx.restoreFocus !== false
            });
        } else {
            const backdrop = document.getElementById('extrator-geral-backdrop');
            if (backdrop) backdrop.style.display = 'none';
        }
    }

    function iniciarMarcacaoDireta() {
        fecharModal({ restoreFocus: false });
        if (window.ExportManager && typeof ExportManager.fecharPainelExportacao === 'function') {
            ExportManager.fecharPainelExportacao({ restoreFocus: false });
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
            _notificar('Selecione ou crie um tópico recursal antes de vincular.', 'aviso');
            return;
        }

        const docTiposDisponiveis = Array.from(
            document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked')
        )
            .map(chk => chk.value)
            .filter(docTipo => _avaliarStatusNoTopico(topicoAtivo, docTipo) === 'disponivel');

        if (docTiposDisponiveis.length === 0) {
            _notificar('Nenhuma peça disponível selecionada (peças já delimitadas ou vinculadas no tópico não podem ser vinculadas novamente).', 'aviso');
            return;
        }

        if (!Array.isArray(topicoAtivo.vinculosGerais)) topicoAtivo.vinculosGerais = [];
        const mapaPecas = new Map(obterPecasAgrupadas().map(p => [p.docTipo, p]));
        let vinculadas = 0;

        docTiposDisponiveis.forEach(docTipo => {
            const peca = mapaPecas.get(docTipo);
            if (!peca || !peca.completa || peca.invalida) return;
            if (!topicoAtivo.vinculosGerais.includes(docTipo)) {
                topicoAtivo.vinculosGerais.push(docTipo);
                vinculadas++;
            }
        });

        if (vinculadas === 0) return;

        const hubEl = document.getElementById('modal-exportacao-avancada');
        const hubEstavaAberto = Boolean(hubEl && hubEl.style.display !== 'none');

        fecharModal({ restoreFocus: !hubEstavaAberto });
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();

        if (hubEstavaAberto && window.ExportManager && typeof ExportManager.abrirPainelExportacao === 'function') {
            ExportManager.abrirPainelExportacao({ pularGuardrail: true });
        }
        atualizarIndicadoresUI();

        _notificar(`${vinculadas} peça(s) vinculada(s) a "${topicoAtivo.nome}" (ligação viva com Peças Gerais).`, 'sucesso');
    }

    function desvincularDoTopico(topicoId, docTipo) {
        if (typeof topicos === 'undefined') return;
        const topico = topicos.find(t => t.id === topicoId);
        if (!topico || !Array.isArray(topico.vinculosGerais)) return;

        topico.vinculosGerais = topico.vinculosGerais.filter(dt => dt !== docTipo);

        _notificar('Peça desvinculada deste tópico (permanece salva em Peças Gerais).', 'sucesso');
        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
        if (window.atualizarStatusBotaoExtrator) window.atualizarStatusBotaoExtrator();
        if (window.ExportManager && typeof ExportManager.abrirPainelExportacao === 'function') {
            ExportManager.abrirPainelExportacao({ pularGuardrail: true });
        }
    }

    async function exportarPecasSelecionadas() {
        if (!window.ExportManager || typeof ExportManager.gerarExportacaoGeral !== 'function') {
            _notificar('Motor de exportação indisponível.', 'erro');
            return;
        }
        if (_exportacaoIndividualEmCurso || (typeof ExportManager.isExporting === 'function' && ExportManager.isExporting())) {
            _notificar('Uma exportação já está em andamento. Aguarde.', 'aviso');
            return;
        }
        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
            _notificar('Carregue o PDF do processo para extrair as peças.', 'aviso');
            return;
        }

        const mapaPecas = new Map(obterPecasAgrupadas().map(p => [p.docTipo, p]));
        const docTiposSelecionados = Array.from(
            document.querySelectorAll('#extrator-geral-list .geral-peca-chk:checked')
        )
            .map(chk => chk.value)
            .filter(dt => {
                const p = mapaPecas.get(dt);
                return Boolean(p && p.completa && !p.invalida);
            });

        if (docTiposSelecionados.length === 0) {
            _notificar('Selecione ao menos uma peça pronta para exportar.', 'aviso');
            return;
        }

        fecharModal({ restoreFocus: false });
        await ExportManager.gerarExportacaoGeral(docTiposSelecionados);
    }

    async function exportarPecaIndividual(docTipo, btnEl = null) {
        if (!docTipo) return;
        if (!window.ExportManager || typeof ExportManager.gerarExportacaoGeral !== 'function') {
            _notificar('Motor de exportação indisponível.', 'erro');
            return;
        }
        if (_exportacaoIndividualEmCurso || (typeof ExportManager.isExporting === 'function' && ExportManager.isExporting())) {
            _notificar('Uma exportação já está em andamento. Aguarde.', 'aviso');
            return;
        }
        if (!window.PdfEngine || !PdfEngine.getPdfDoc()) {
            _notificar('Carregue o PDF do processo para extrair as peças.', 'aviso');
            return;
        }

        _exportacaoIndividualEmCurso = true;
        _definirEstadoExportandoUI(true, btnEl);
        try {
            await ExportManager.gerarExportacaoGeral([docTipo]);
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
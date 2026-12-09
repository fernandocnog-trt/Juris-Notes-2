/* ================================================
   ai_pecas-service.js — v1.3.0 (Agravo de Instrumento)
   Serviço Puro de Domínio para Peças e Marcos de Extração (SSOT)
   Sem dependência de DOM ou Storage.
   ================================================ */
window.JurisPecas = (function () {
    'use strict';

    // Dicionário adaptado às chaves oficiais do #extrator-doc-select (Módulo AI),
    // mantendo chaves adicionais como fallback de compatibilidade entre módulos.
    const DOC_NOMES = Object.freeze({
        sentenca: 'Decisão Agravada / Sentença',
        decisao_originaria: 'Sentença / Decisão Originária',
        recurso_autora: 'Agravo de Instrumento (Autora)',
        recurso_re: 'Agravo de Instrumento (Ré 1)',
        recurso_re2: 'Agravo de Instrumento (Ré 2)',
        contrarrazões_autora: 'Contraminuta (Autora)',
        contrarrazões_re: 'Contraminuta (Ré 1)',
        contrarrazões_re2: 'Contraminuta (Ré 2)',
        contrarrazoes_autora: 'Contraminuta (Autora)',
        contrarrazoes_re: 'Contraminuta (Ré 1)',
        contrarrazoes_re2: 'Contraminuta (Ré 2)',
        inicial: 'Recurso Ordinário Trancado',
        agravo_peticao_trancado: 'Agravo de Petição Trancado',
        embargos_declaracao: 'Embargos de Declaração',
        certidao_intimacao: 'Certidão de Intimação / Publicação',
        guia_preparo: 'Guia de Preparo (Custas / Depósito / GFIP)',
        comprovante_bancario: 'Comprovante Bancário / Seguro Garantia',
        procuracao_mandato: 'Procuração / Substabelecimento',
        manifestacao_parte: 'Manifestação de Parte',
        // Fallbacks de compatibilidade (outros módulos / backups legados)
        agravo_peticao_exequente: 'Agravo de Petição (Exequente)',
        agravo_peticao_executada: 'Agravo de Petição (Executada)',
        agravo_peticao_terceiro: 'Agravo de Petição (Terceiro)',
        contraminuta_agravo: 'Contraminuta (ao Agravo)',
        contestacao: 'Contestação (Ré 1)',
        contestacao_re2: 'Contestação (Ré 2)'
    });

    // Sets fechados (lookup O(1)) — elimina falsos positivos por substring em peças custom_*
    const SET_DECISAO = new Set(['sentenca']);
    const SET_RECURSO = new Set([
        'recurso_autora',
        'recurso_re',
        'recurso_re2',
        'agravo_peticao_exequente',
        'agravo_peticao_executada',
        'agravo_peticao_terceiro'
    ]);
    const SET_RESPOSTA = new Set([
        'contrarrazões_autora',
        'contrarrazões_re',
        'contrarrazões_re2',
        'contrarrazoes_autora',
        'contrarrazoes_re',
        'contrarrazoes_re2',
        'contraminuta_agravo'
    ]);

    function resolverNome(docTipo, docLabel = null) {
        if (docLabel && String(docLabel).trim()) return String(docLabel).trim();
        if (DOC_NOMES[docTipo]) return DOC_NOMES[docTipo];
        if (!docTipo) return 'Peça Processual';
        return String(docTipo)
            .replace(/^custom_/, '')
            .replace(/_/g, ' ')
            .replace(/\b\w/g, c => c.toUpperCase());
    }

    /**
     * Classificação estrita (Módulo AI):
     *  - 'decisao'  -> apenas sentenca (Decisão Agravada / Sentença)
     *  - 'recurso'  -> apenas agravos de instrumento / agravos de petição
     *  - 'resposta' -> contraminuta (não contamina <inteiro_teor_recurso> nem acende "Contexto Completo")
     *  - 'outra'    -> Recurso Ordinário Trancado (inicial), contestação e todas as peças personalizadas (custom_*)
     * @returns {'decisao' | 'recurso' | 'resposta' | 'outra'}
     */
    function classificarPeca(docTipo) {
        if (!docTipo) return 'outra';
        const chave = String(docTipo).trim();
        if (chave.startsWith('custom_')) return 'outra';
        if (SET_DECISAO.has(chave)) return 'decisao';
        if (SET_RECURSO.has(chave)) return 'recurso';
        if (SET_RESPOSTA.has(chave)) return 'resposta';
        return 'outra';
    }

    function _normalizarSegmento(marco) {
        const seg = Number(marco && marco.segmento);
        return (Number.isInteger(seg) && seg >= 1) ? seg : 1;
    }

    /**
     * Invariante de domínio (Fix A2):
     * Garante que `continua: true` exista apenas no marco `fim` de maior segmento da peça.
     */
    function normalizarContinua(listaMarcos, docTipo) {
        if (!Array.isArray(listaMarcos) || !docTipo) return 0;
        const fins = listaMarcos.filter(m => m && m.docTipo === docTipo && m.fronteira === 'fim');
        const ultimoSegComFim = fins.reduce((max, m) => Math.max(max, _normalizarSegmento(m)), 0);
        fins.forEach(m => {
            if (_normalizarSegmento(m) !== ultimoSegComFim || !m.continua) {
                delete m.continua;
            }
        });
        return ultimoSegComFim;
    }

    function agruparPares(marcos, totalPaginasPdf = null) {
        const mapa = new Map();

        (Array.isArray(marcos) ? marcos : []).forEach(m => {
            if (!m || !m.docTipo || !m.fronteira) return;
            if (!mapa.has(m.docTipo)) {
                mapa.set(m.docTipo, {
                    docTipo: m.docTipo,
                    docLabel: m.docLabel || null,
                    segmentosMap: new Map()
                });
            }
            const grupo = mapa.get(m.docTipo);
            if (m.docLabel && !grupo.docLabel) grupo.docLabel = m.docLabel;

            const segNum = _normalizarSegmento(m);
            if (!grupo.segmentosMap.has(segNum)) {
                grupo.segmentosMap.set(segNum, { segmento: segNum, inicio: null, fim: null });
            }
            const seg = grupo.segmentosMap.get(segNum);
            if (m.fronteira === 'inicio') seg.inicio = { ...m, segmento: segNum };
            if (m.fronteira === 'fim') seg.fim = { ...m, segmento: segNum, continua: Boolean(m.continua) };
        });

        const temLimite = Number.isInteger(totalPaginasPdf) && totalPaginasPdf > 0;

        return Array.from(mapa.values()).map(item => {
            const trechosOrdenados = Array.from(item.segmentosMap.values())
                .sort((a, b) => a.segmento - b.segmento)
                .map((seg, idx, arr) => {
                    const inicioFora = Boolean(temLimite && seg.inicio && seg.inicio.pagina > totalPaginasPdf);
                    const fimFora = Boolean(temLimite && seg.fim && seg.fim.pagina > totalPaginasPdf);
                    const pagsFora = [
                        ...(inicioFora ? [seg.inicio.pagina] : []),
                        ...(fimFora ? [seg.fim.pagina] : [])
                    ];
                    const ehUltimo = idx === arr.length - 1;
                    // Somente o último trecho com fim pode representar pausa aberta
                    const emPausa = Boolean(ehUltimo && seg.fim && seg.fim.continua);

                    return {
                        segmento: seg.segmento,
                        ordem: idx + 1,
                        inicio: seg.inicio,
                        fim: seg.fim,
                        continua: emPausa,
                        ehUltimo,
                        completo: Boolean(seg.inicio && seg.fim),
                        invalido: pagsFora.length > 0,
                        pagsFora
                    };
                });

            const ultimoTrecho = trechosOrdenados[trechosOrdenados.length - 1] || null;
            const aguardandoContinuacao = Boolean(ultimoTrecho && ultimoTrecho.continua);
            const todosTrechosCompletos = trechosOrdenados.length > 0 && trechosOrdenados.every(t => t.completo);
            const completa = todosTrechosCompletos && !aguardandoContinuacao;

            const todasPagsFora = [...new Set(trechosOrdenados.flatMap(t => t.pagsFora))];
            const invalida = todasPagsFora.length > 0;
            const motivoInvalida = invalida
                ? `Página(s) ${todasPagsFora.join(', ')} excedem o PDF atual (${totalPaginasPdf} págs.).`
                : null;

            // Compatibilidade retroativa com PecaContextManager e consumidores legados
            const primeiroComInicio = trechosOrdenados.find(t => t.inicio)?.inicio || null;
            const ultimoComFim = [...trechosOrdenados].reverse().find(t => t.fim)?.fim || null;
            const temMultiplosTrechos = trechosOrdenados.length > 1 || aguardandoContinuacao;

            return {
                docTipo: item.docTipo,
                docLabel: item.docLabel,
                inicio: primeiroComInicio,
                fim: ultimoComFim,
                trechos: trechosOrdenados,
                temMultiplosTrechos,
                aguardandoContinuacao,
                nome: resolverNome(item.docTipo, item.docLabel),
                categoria: classificarPeca(item.docTipo),
                completa,
                invalida,
                motivoInvalida
            };
        });
    }

    /**
     * Classifica o papel visual e semântico de um marco no PDF.
     */
    function classificarPapelMarco(par, marco) {
        if (!par || !marco || !Array.isArray(par.trechos) || par.trechos.length === 0) {
            return {
                papel: marco?.fronteira === 'inicio' ? 'inicio_simples' : 'fim_simples',
                isIntermediario: false,
                ordemTrecho: 1,
                totalTrechos: 1
            };
        }

        const segAlvo = _normalizarSegmento(marco);
        const idx = par.trechos.findIndex(t => t.segmento === segAlvo);
        const pos = idx >= 0 ? idx : 0;
        const total = par.trechos.length;

        if (!par.temMultiplosTrechos) {
            return {
                papel: marco.fronteira === 'inicio' ? 'inicio_simples' : 'fim_simples',
                isIntermediario: false,
                ordemTrecho: 1,
                totalTrechos: 1
            };
        }

        if (marco.fronteira === 'inicio') {
            const isIntermediario = pos > 0;
            return {
                papel: isIntermediario ? 'inicio_intermediario' : 'inicio_definitivo',
                isIntermediario,
                ordemTrecho: pos + 1,
                totalTrechos: total
            };
        }

        const isIntermediario = Boolean(marco.continua) || pos < (total - 1);
        return {
            papel: isIntermediario ? 'fim_intermediario' : 'fim_definitivo',
            isIntermediario,
            ordemTrecho: pos + 1,
            totalTrechos: total
        };
    }

    /**
     * Resolve deterministicamente o segmento de destino de um novo marco e fornece
     * sinais de risco para a UI (substituição de pausa aberta, reparo do meio, página anterior).
     */
    function resolverProximoSegmento(marcosExistentes, docTipo, fronteira) {
        const pares = agruparPares(marcosExistentes || []);
        const par = pares.find(p => p.docTipo === docTipo);

        if (!par || par.trechos.length === 0) {
            return {
                segmento: 1,
                ordemVisual: 1,
                acao: 'novo_trecho',
                totalAtual: 0,
                aguardandoContinuacao: false,
                temSegmentoPosteriorFechado: false,
                paginaFimAnterior: null
            };
        }

        const trechos = par.trechos;
        const ultimo = trechos[trechos.length - 1];
        const maxSegComFim = trechos.reduce((m, t) => (t.fim ? Math.max(m, t.segmento) : m), 0);

        if (fronteira === 'inicio') {
            const semInicio = trechos.find(t => !t.inicio);
            if (semInicio) {
                return {
                    segmento: semInicio.segmento,
                    ordemVisual: semInicio.ordem,
                    acao: 'completar_inicio',
                    totalAtual: trechos.length,
                    aguardandoContinuacao: par.aguardandoContinuacao,
                    temSegmentoPosteriorFechado: maxSegComFim > semInicio.segmento,
                    paginaFimAnterior: null
                };
            }
            if (ultimo.fim && ultimo.continua) {
                const pagFimAnt = ultimo.inicio
                    ? Math.max(ultimo.inicio.pagina, ultimo.fim.pagina)
                    : ultimo.fim.pagina;
                return {
                    segmento: ultimo.segmento + 1,
                    ordemVisual: trechos.length + 1,
                    acao: 'retomada',
                    totalAtual: trechos.length,
                    aguardandoContinuacao: true,
                    temSegmentoPosteriorFechado: false,
                    paginaFimAnterior: pagFimAnt
                };
            }
            return {
                segmento: ultimo.segmento,
                ordemVisual: ultimo.ordem,
                acao: 'substituir_inicio',
                totalAtual: trechos.length,
                aguardandoContinuacao: par.aguardandoContinuacao,
                temSegmentoPosteriorFechado: false,
                paginaFimAnterior: null
            };
        }

        // fronteira === 'fim' (definitivo ou parcial)
        const abertoSemFim = trechos.find(t => t.inicio && !t.fim);
        if (abertoSemFim) {
            return {
                segmento: abertoSemFim.segmento,
                ordemVisual: abertoSemFim.ordem,
                acao: 'fechar_trecho',
                totalAtual: trechos.length,
                aguardandoContinuacao: par.aguardandoContinuacao,
                temSegmentoPosteriorFechado: maxSegComFim > abertoSemFim.segmento,
                paginaFimAnterior: null
            };
        }

        return {
            segmento: ultimo.segmento,
            ordemVisual: ultimo.ordem,
            acao: 'substituir_fim',
            totalAtual: trechos.length,
            aguardandoContinuacao: par.aguardandoContinuacao,
            temSegmentoPosteriorFechado: false,
            paginaFimAnterior: ultimo.fim ? ultimo.fim.pagina : null
        };
    }

    /**
     * Formata resumo legível de páginas para 1 ou N trechos.
     */
    function formatarResumoFolhas(par, formatarPagFn) {
        const fmt = typeof formatarPagFn === 'function' ? formatarPagFn : (p => String(p));
        if (!par || !Array.isArray(par.trechos) || par.trechos.length === 0) return '—';

        if (par.trechos.length === 1) {
            const t = par.trechos[0];
            const ini = t.inicio ? `fl. ${fmt(t.inicio.pagina)}` : '—';
            const fim = t.fim ? `fl. ${fmt(t.fim.pagina)}` : '—';
            return t.completo ? `${ini} a ${fim}` : `Início: ${ini} | Fim: ${fim}`;
        }

        const faixas = par.trechos.map(t => {
            const ini = t.inicio ? fmt(t.inicio.pagina) : '?';
            const fim = t.fim ? fmt(t.fim.pagina) : '?';
            return `fls. ${ini}–${fim}`;
        });
        return `${par.trechos.length} trechos: ${faixas.join('; ')}`;
    }

    /**
     * Resolve marcos efetivos de um tópico (marcações próprias têm precedência absoluta sobre vinculosGerais).
     */
    function obterMarcosEfetivos(topico, marcosGerais = [], totalPaginasPdf = null) {
        if (!topico) return [];

        const proprios = agruparPares(topico.marcosExtracao || [], totalPaginasPdf);
        const gerais = agruparPares(marcosGerais || [], totalPaginasPdf);
        const mapaGerais = new Map(gerais.map(g => [g.docTipo, g]));
        const vinculosSet = new Set(Array.isArray(topico.vinculosGerais) ? topico.vinculosGerais : []);

        const resultado = [];
        const docTiposProprios = new Set();

        proprios.forEach(p => {
            docTiposProprios.add(p.docTipo);
            resultado.push({
                ...p,
                origem: 'proprio',
                sobrescreveVinculo: vinculosSet.has(p.docTipo)
            });
        });

        vinculosSet.forEach(docTipo => {
            if (docTiposProprios.has(docTipo)) return;
            const parGeral = mapaGerais.get(docTipo);
            if (!parGeral) return;
            resultado.push({
                ...parGeral,
                origem: 'geral',
                sobrescreveVinculo: false
            });
        });

        return resultado;
    }

    return {
        DOC_NOMES,
        resolverNome,
        classificarPeca,
        normalizarContinua,
        agruparPares,
        obterMarcosEfetivos,
        classificarPapelMarco,
        resolverProximoSegmento,
        formatarResumoFolhas
    };
})();
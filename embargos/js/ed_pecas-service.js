/* ================================================
   ed_pecas-service.js — v1.1.0
   Serviço Puro de Domínio para Peças e Marcos de Extração (ED — SSOT)
   Suporte nativo a chave composta ciente de polo: `${docTipo}|${polo}`
   Sem dependência de DOM ou Storage.
   ================================================ */
window.JurisPecas = (function () {
    'use strict';

    const DOC_NOMES = Object.freeze({
        decisao: 'Decisão Embargada (Sentença/Acórdão)',
        embargos: 'Inteiro Teor dos Embargos',
        recurso_ordinario: 'Recurso Ordinário',
        contrarrazoes: 'Contrarrazões ao RO',
        contraminuta: 'Contraminuta aos EDs',
        peticao_inicial: 'Petição Inicial',
        contestacao: 'Contestação',
        impugnacao_contestacao: 'Impugnação à Contestação',
        reconvencao: 'Reconvenção',
        defesa_reconvencao: 'Defesa à Reconvenção',
        audiencia_instrucao: 'Audiência de Instrução',
        ata_audiencia: 'Ata de Audiência',
        sentenca_primeiro_grau: 'Sentença de 1º Grau (Origem)',
        laudo_pericial: 'Laudo Pericial',
        impugnacao_laudo: 'Impugnação ao Laudo Pericial',
        atos_secretaria: 'Atos da Secretaria / Certidões'
    });

    // Sets fechados (lookup O(1)) — elimina falsos positivos por substring e protege custom_* / sentenca_primeiro_grau
    const SET_DECISAO = new Set(['decisao']);
    const SET_EMBARGOS = new Set(['embargos']);
    const SET_RESPOSTA = new Set([
        'contraminuta',
        'contrarrazoes'
    ]);

    function normalizarPolo(polo) {
        const limpo = polo ? String(polo).trim() : '';
        return limpo || 'Comum';
    }

    function gerarChaveComposta(docTipo, polo = 'Comum') {
        const tipoLimpo = String(docTipo || '').trim();
        return `${tipoLimpo}|${normalizarPolo(polo)}`;
    }

    function parseChaveComposta(chave) {
        if (!chave) {
            return { docTipo: '', polo: 'Comum', chave: '|Comum' };
        }
        const str = String(chave);
        const sepIdx = str.indexOf('|');
        if (sepIdx === -1) {
            const docTipo = str.trim();
            return { docTipo, polo: 'Comum', chave: `${docTipo}|Comum` };
        }
        const docTipo = str.slice(0, sepIdx).trim();
        const polo = normalizarPolo(str.slice(sepIdx + 1));
        return { docTipo, polo, chave: `${docTipo}|${polo}` };
    }

    function normalizarChave(chaveOuDocTipo, poloOpcional = null) {
        if (poloOpcional !== null && poloOpcional !== undefined) {
            return gerarChaveComposta(chaveOuDocTipo, poloOpcional);
        }
        return parseChaveComposta(chaveOuDocTipo).chave;
    }

    /**
     * Resolve o nome legível de uma peça processual do ED.
     * - Com 2 argumentos (docTipo, docLabel): retorna apenas o nome-base (ideal para tooltip que já exibe Polo separado).
     * - Com 3 argumentos (docTipo, docLabel, polo): anexa ` (${polo})` quando polo !== 'Comum'.
     */
    function resolverNome(docTipo, docLabel = null, polo = 'Comum') {
        let base;
        if (docLabel && String(docLabel).trim()) {
            base = String(docLabel).trim();
        } else if (DOC_NOMES[docTipo]) {
            base = DOC_NOMES[docTipo];
        } else if (!docTipo) {
            base = 'Peça Processual';
        } else {
            base = String(docTipo)
                .replace(/^custom_/, '')
                .replace(/_/g, ' ')
                .replace(/\b\w/g, c => c.toUpperCase());
        }

        const poloNorm = normalizarPolo(polo);
        return poloNorm !== 'Comum' ? `${base} (${poloNorm})` : base;
    }

    /**
     * Classificação estrita para Embargos de Declaração:
     *  - 'decisao'   -> apenas decisao (Decisão Embargada; sentenca_primeiro_grau NÃO entra aqui)
     *  - 'embargos'  -> apenas embargos (Inteiro Teor dos Embargos)
     *  - 'resposta'  -> contraminuta e contrarrazoes (roteadas a Confronto; não acendem "Contexto Completo")
     *  - 'confronto' -> demais peças de origem/provas e todas as peças personalizadas (custom_*)
     * @returns {'decisao' | 'embargos' | 'resposta' | 'confronto'}
     */
    function classificarPeca(docTipoOuChave) {
        if (!docTipoOuChave) return 'confronto';
        const { docTipo } = parseChaveComposta(docTipoOuChave);
        if (!docTipo || docTipo.startsWith('custom_')) return 'confronto';
        if (SET_DECISAO.has(docTipo)) return 'decisao';
        if (SET_EMBARGOS.has(docTipo)) return 'embargos';
        if (SET_RESPOSTA.has(docTipo)) return 'resposta';
        return 'confronto';
    }

    function _normalizarSegmento(marco) {
        const seg = Number(marco && marco.segmento);
        return (Number.isInteger(seg) && seg >= 1) ? seg : 1;
    }

    /**
     * Invariante de domínio ciente de polo (Fix A2):
     * Garante que `continua: true` exista apenas no marco `fim` de maior segmento
     * da chave composta (`docTipo|polo`), isolando polos distintos do mesmo documento.
     */
    function normalizarContinua(listaMarcos, chaveOuDocTipo, poloOpcional = null) {
        if (!Array.isArray(listaMarcos) || !chaveOuDocTipo) return 0;
        const chaveAlvo = normalizarChave(chaveOuDocTipo, poloOpcional);
        const fins = listaMarcos.filter(
            m => m && m.fronteira === 'fim' && gerarChaveComposta(m.docTipo, m.polo) === chaveAlvo
        );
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
            const polo = normalizarPolo(m.polo);
            const chave = gerarChaveComposta(m.docTipo, polo);

            if (!mapa.has(chave)) {
                mapa.set(chave, {
                    chave,
                    docTipo: m.docTipo,
                    docLabel: m.docLabel || null,
                    polo,
                    segmentosMap: new Map()
                });
            }

            const grupo = mapa.get(chave);
            if (m.docLabel && !grupo.docLabel) grupo.docLabel = m.docLabel;

            const segNum = _normalizarSegmento(m);
            if (!grupo.segmentosMap.has(segNum)) {
                grupo.segmentosMap.set(segNum, { segmento: segNum, inicio: null, fim: null });
            }
            const seg = grupo.segmentosMap.get(segNum);
            if (m.fronteira === 'inicio') seg.inicio = { ...m, polo, segmento: segNum };
            if (m.fronteira === 'fim') seg.fim = { ...m, polo, segmento: segNum, continua: Boolean(m.continua) };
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
                chave: item.chave,
                docTipo: item.docTipo,
                docLabel: item.docLabel,
                polo: item.polo,
                inicio: primeiroComInicio,
                fim: ultimoComFim,
                trechos: trechosOrdenados,
                temMultiplosTrechos,
                aguardandoContinuacao,
                nomeBase: resolverNome(item.docTipo, item.docLabel),
                nome: resolverNome(item.docTipo, item.docLabel, item.polo),
                categoria: classificarPeca(item.docTipo),
                completa,
                invalida,
                motivoInvalida
            };
        });
    }

    /**
     * Resolve marcos efetivos de um tópico de ED:
     * marcações próprias em topico.marcosExtracao têm precedência absoluta sobre
     * topico.vinculosGerais para a mesma chave composta (`docTipo|polo`).
     */
    function obterMarcosEfetivos(topico, marcosGerais = [], totalPaginasPdf = null) {
        if (!topico) return [];

        const proprios = agruparPares(topico.marcosExtracao || [], totalPaginasPdf);
        const gerais = agruparPares(marcosGerais || [], totalPaginasPdf);
        const mapaGerais = new Map(gerais.map(g => [g.chave, g]));
        const vinculosSet = new Set(
            (Array.isArray(topico.vinculosGerais) ? topico.vinculosGerais : [])
                .filter(Boolean)
                .map(v => normalizarChave(v))
        );

        const resultado = [];
        const chavesProprias = new Set();

        proprios.forEach(p => {
            chavesProprias.add(p.chave);
            resultado.push({
                ...p,
                origem: 'proprio',
                sobrescreveVinculo: vinculosSet.has(p.chave)
            });
        });

        vinculosSet.forEach(chaveVinculo => {
            if (chavesProprias.has(chaveVinculo)) return;
            const parGeral = mapaGerais.get(chaveVinculo);
            if (!parGeral) return;
            resultado.push({
                ...parGeral,
                origem: 'geral',
                sobrescreveVinculo: false
            });
        });

        return resultado;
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
     * Resolve deterministicamente o segmento de destino de um novo marco (ciente de polo)
     * e fornece sinais de risco para a UI (substituição de pausa aberta, reparo do meio, página anterior).
     */
    function resolverProximoSegmento(marcosExistentes, chaveOuDocTipo, fronteira, poloOpcional = null) {
        const chaveAlvo = normalizarChave(chaveOuDocTipo, poloOpcional);
        const pares = agruparPares(marcosExistentes || []);
        const par = pares.find(p => p.chave === chaveAlvo);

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

    return {
        DOC_NOMES,
        normalizarPolo,
        gerarChaveComposta,
        parseChaveComposta,
        normalizarChave,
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
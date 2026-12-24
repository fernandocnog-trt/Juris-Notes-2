/* ================================================
   pecas-service.js — v1.6.0
   Serviço Puro de Domínio para Peças e Marcos de Extração (SSOT)
   Sem dependência de DOM ou Storage.
   ================================================ */
window.JurisPecas = (function () {
    'use strict';

    const DOC_NOMES = Object.freeze({
        sentenca: 'Sentença / Decisão',
        sentenca_embargos: 'Sentença de Embargos de Declaração',
        agravo_peticao_exequente: 'Agravo de Petição (Exequente)',
        agravo_peticao_executada: 'Agravo de Petição (Executada)',
        agravo_peticao_executada2: 'Agravo de Petição (Executada 2)',
        agravo_peticao_terceiro: 'Agravo de Petição (Terceiro)',
        contraminuta_agravo: 'Contraminuta (ao Agravo)',
        recurso_autora: 'Recurso (Autora)',
        recurso_re: 'Recurso (Ré 1)',
        recurso_re2: 'Recurso (Ré 2)',
        contrarrazões_autora: 'Contrarrazões (Autora)',
        contrarrazões_re: 'Contrarrazões (Ré 1)',
        contrarrazões_re2: 'Contrarrazões (Ré 2)',
        embargos_autora: 'Embargos de Declaração (Autora)',
        embargos_re: 'Embargos de Declaração (Ré 1)',
        embargos_re2: 'Embargos de Declaração (Ré 2)',
        inicial: 'Petição Inicial',
        contestacao: 'Contestação (Ré 1)',
        contestacao_re2: 'Contestação (Ré 2)',
        impugnacao_contestacao: 'Impugnação à Contestação',
        reconvencao: 'Reconvenção',
        defesa_reconvencao: 'Defesa à Reconvenção',
        razoes_finais: 'Razões Finais',
        ata_audiencia: 'Ata de Audiência',
        laudo_pericial: 'Laudo Pericial',
        impugnacao_laudo_autora: 'Impugnação ao Laudo (Autora)',
        impugnacao_laudo_re: 'Impugnação ao Laudo (Ré 1)',
        impugnacao_laudo_re2: 'Impugnação ao Laudo (Ré 2)'
    });

    // Sets fechados (lookup O(1)) — elimina falsos positivos por substring em peças custom_*
    // SET_DECISAO permanece exclusivo de 'sentenca' para não quebrar atualizarStatusBotaoExtrator()
    const SET_DECISAO = new Set(['sentenca']);
    const SET_DECISAO_EMBARGOS = new Set(['sentenca_embargos']);
    const SET_RECURSO = new Set([
        'recurso_autora',
        'recurso_re',
        'recurso_re2',
        'agravo_peticao_exequente',
        'agravo_peticao_executada',
        'agravo_peticao_executada2',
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
     * Classificação estrita:
     *  - 'decisao'  -> apenas sentenca
     *  - 'recurso'  -> apenas recursos ordinários e agravos de petição
     *  - 'resposta' -> contrarrazões e contraminuta (não confundem o LLM nem acendem "Contexto Completo")
     *  - 'outra'    -> inicial, contestação e todas as peças personalizadas (custom_*)
     * @returns {'decisao' | 'decisao_embargos' | 'recurso' | 'resposta' | 'outra'}
     */
    function classificarPeca(docTipo) {
        if (!docTipo) return 'outra';
        const chave = String(docTipo).trim();
        if (chave.startsWith('custom_')) return 'outra';
        if (SET_DECISAO.has(chave)) return 'decisao';
        if (SET_DECISAO_EMBARGOS.has(chave)) return 'decisao_embargos';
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
     * Garante que continua: true exista apenas no marco fim de maior segmento da peça.
     * @returns {number} Maior número de segmento com marco fim encontrado (0 se nenhum).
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
     * Resolve marcos efetivos de um tópico (próprios têm precedência absoluta sobre vinculosGerais).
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

    const DOC_TIPO_PARA_CLASSIFICACAO = Object.freeze({
        sentenca_embargos:        Object.freeze({ docLabel: 'Sentença de Embargos de Declaração', fase: 3, poloSugerido: 'Juízo',        isPoloAmbiguo: false }),
        embargos_autora:          Object.freeze({ docLabel: 'Documento / Manifestação',           fase: 4, poloSugerido: 'Parte Autora', isPoloAmbiguo: false, nomeManualSugerido: 'Embargos de Declaração' }),
        embargos_re:              Object.freeze({ docLabel: 'Documento / Manifestação',           fase: 4, poloSugerido: 'Parte Ré',     isPoloAmbiguo: false, nomeManualSugerido: 'Embargos de Declaração' }),
        embargos_re2:             Object.freeze({ docLabel: 'Documento / Manifestação',           fase: 4, poloSugerido: 'Parte Ré',     isPoloAmbiguo: false, nomeManualSugerido: 'Embargos de Declaração' }),
        inicial:                  Object.freeze({ docLabel: 'Petição Inicial',              fase: 2, poloSugerido: 'Parte Autora',    isPoloAmbiguo: false }),
        impugnacao_contestacao:   Object.freeze({ docLabel: 'Impugnação à Contestação',     fase: 2, poloSugerido: 'Parte Autora',    isPoloAmbiguo: false }),
        reconvencao:              Object.freeze({ docLabel: 'Reconvenção',                  fase: 2, poloSugerido: 'Parte Ré',        isPoloAmbiguo: false }),
        defesa_reconvencao:       Object.freeze({ docLabel: 'Defesa à Reconvenção',         fase: 2, poloSugerido: 'Parte Autora',    isPoloAmbiguo: false }),
        razoes_finais:            Object.freeze({ docLabel: 'Razões Finais',                fase: 2, poloSugerido: null,              isPoloAmbiguo: true }),
        'contrarrazões_autora':   Object.freeze({ docLabel: 'Contrarrazões',                fase: 1, poloSugerido: 'Parte Autora',    isPoloAmbiguo: false }),
        contrarrazoes_autora:     Object.freeze({ docLabel: 'Contrarrazões',                fase: 1, poloSugerido: 'Parte Autora',    isPoloAmbiguo: false }),
        'contrarrazões_re':       Object.freeze({ docLabel: 'Contrarrazões',                fase: 1, poloSugerido: 'Parte Ré',        isPoloAmbiguo: false }),
        contrarrazoes_re:         Object.freeze({ docLabel: 'Contrarrazões',                fase: 1, poloSugerido: 'Parte Ré',        isPoloAmbiguo: false }),
        'contrarrazões_re2':      Object.freeze({ docLabel: 'Contrarrazões',                fase: 1, poloSugerido: 'Parte Ré',        isPoloAmbiguo: false }),
        contrarrazoes_re2:        Object.freeze({ docLabel: 'Contrarrazões',                fase: 1, poloSugerido: 'Parte Ré',        isPoloAmbiguo: false }),
        ata_audiencia:            Object.freeze({ docLabel: 'Ata de Audiência',             fase: 4, poloSugerido: null,              isPoloAmbiguo: true }),
        laudo_pericial:           Object.freeze({ docLabel: 'Laudo Pericial',               fase: 4, poloSugerido: 'Perito',          isPoloAmbiguo: false }),
        impugnacao_laudo_autora:  Object.freeze({ docLabel: 'Impugnação ao Laudo Pericial', fase: 4, poloSugerido: 'Parte Autora',    isPoloAmbiguo: false }),
        impugnacao_laudo_re:      Object.freeze({ docLabel: 'Impugnação ao Laudo Pericial', fase: 4, poloSugerido: 'Parte Ré',        isPoloAmbiguo: false }),
        impugnacao_laudo_re2:     Object.freeze({ docLabel: 'Impugnação ao Laudo Pericial', fase: 4, poloSugerido: 'Parte Ré',        isPoloAmbiguo: false }),
        agravo_peticao_exequente: Object.freeze({ docLabel: 'Agravo de Petição',            fase: 1, poloSugerido: 'Parte Exequente', isPoloAmbiguo: false }),
        agravo_peticao_executada: Object.freeze({ docLabel: 'Agravo de Petição',            fase: 1, poloSugerido: 'Parte Executada', isPoloAmbiguo: false }),
        agravo_peticao_executada2: Object.freeze({ docLabel: 'Agravo de Petição',           fase: 1, poloSugerido: 'Parte Executada', isPoloAmbiguo: false }),
        agravo_peticao_terceiro:  Object.freeze({ docLabel: 'Agravo de Petição',            fase: 1, poloSugerido: null,              isPoloAmbiguo: true, exigirTerceiroHint: true }),
        contraminuta_agravo:      Object.freeze({ docLabel: 'Contraminuta (ao Agravo)',     fase: 1, poloSugerido: null,              isPoloAmbiguo: true })
    });

    /**
     * SSOT de normalização de slug (preserva formato snake_case com '_' compatível com backups existentes
     * e com JurisPecas.resolverNome()). Consumido por interaction-tools.js e pelo classificador léxico.
     */
    function normalizarChaveSlug(texto) {
        return String(texto || '')
            .trim()
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_|_$/g, '');
    }

    function gerarDocTipoCustom(texto) {
        const slugBase = normalizarChaveSlug(texto);
        return slugBase.length >= 2 ? `custom_${slugBase}` : null;
    }

    /**
     * Normalização léxica para reconhecimento de texto livre: remove acentos e normaliza ordinais ª/º.
     */
    function _normalizarLexico(texto) {
        return String(texto || '')
            .replace(/ª/g, 'A')
            .replace(/º/g, 'O')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toUpperCase()
            .replace(/\s+/g, ' ')
            .trim();
    }

    function _detectarPoloLivre(norm) {
        if (/\bEXEQUENTE\b/.test(norm)) return { chave: 'exequente', polo: 'Parte Exequente' };
        if (/\b(2A?\s*EXECUTAD[AO]|EXECUTAD[AO]\s*2|SEGUNDA\s*EXECUTAD[AO])\b/.test(norm)) {
            return { chave: 'executada2', polo: 'Parte Executada' };
        }
        if (/\bEXECUTAD[AO]S?\b/.test(norm)) return { chave: 'executada', polo: 'Parte Executada' };
        if (/\bTERCEIR[AO]\b/.test(norm)) return { chave: 'terceiro', polo: null };
        if (/\b(2A?\s*RE|RE\s*2|SEGUNDA\s*RE|2A?\s*RECLAMAD[AO]|RECLAMAD[AO]\s*2|2A?\s*RECORRENTE)\b/.test(norm)) {
            return { chave: 're2', polo: 'Parte Ré' };
        }
        if (/\b(AUTOR[A]?|RECLAMANTE|PARTE\s+AUTORA|OBREIR[AO])\b/.test(norm)) {
            return { chave: 'autora', polo: 'Parte Autora' };
        }
        if (/\b(1A?\s*RE|RE\s*1|PRIMEIRA\s*RE|RE|REU|RECLAMAD[AO]S?|PARTE\s+RE|EMPREGADOR[A]?|EMPRESA)\b/.test(norm)) {
            return { chave: 're', polo: 'Parte Ré' };
        }
        return null;
    }

    function mapearDocTipoParaClassificacao(docTipo, docLabel = null) {
        if (!docTipo) return null;
        const chave = String(docTipo).trim();
        if (DOC_TIPO_PARA_CLASSIFICACAO[chave]) {
            return { nomeManualSugerido: null, ...DOC_TIPO_PARA_CLASSIFICACAO[chave] };
        }
        if (chave.startsWith('custom_')) {
            return {
                docLabel: 'Documento (Prova Pré-constituída)',
                fase: 4,
                poloSugerido: null,
                isPoloAmbiguo: false,
                nomeManualSugerido: resolverNome(chave, docLabel)
            };
        }
        return null;
    }

    const REGEX_ATO_PARTE_SOBRE_LAUDO = /\b(MANIFESTACAO|CIENCIA|CONCORDANCIA|DISCORDANCIA|QUESITOS|HONORARIOS)\b/;
    const REGEX_AGRAVO_NAO_PETICAO    = /\b(INSTRUMENTO|REGIMENTAL|INTERNO|RETIDO)\b/;
    const REGEX_NAO_DECISAO_JUDICIAL  = /\b(MANIFESTACAO|CIENCIA|RECURSO|CONTRARRAZOES|IMPUGNACAO|PETICAO|CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO|PUBLICACAO|EXPEDIENTE|COMPROVANTE|GUIA|DEPOSITO|EDITAL)\b/;

    /**
     * Classificador léxico leve para nomes livres de Marcadores Favoritos.
     * Blindado contra falsos positivos (Manifestação sobre Laudo, Agravo de Instrumento,
     * Ata de Audiência Inicial) e com cobertura para peças primárias (evita rebaixamento Tier 3 > Tier 4).
     */
    function classificarNomeLivre(nomeOriginal) {
        const textoOriginal = String(nomeOriginal || '').replace(/\s+/g, ' ').trim();
        if (!textoOriginal) return null;

        const norm = _normalizarLexico(textoOriginal);
        const slugCustom = gerarDocTipoCustom(textoOriginal) || 'custom';
        const res = (
            docLabel, fase, poloSugerido, isPoloAmbiguo,
            extratorDocTipo, extratorDocLabel = null, extratorAmbiguidade = null,
            nomeManualSugerido = null, exigirTerceiroHint = false
        ) => ({
            docLabel, fase, poloSugerido, isPoloAmbiguo, nomeManualSugerido,
            exigirTerceiroHint, extratorDocTipo, extratorDocLabel, extratorAmbiguidade
        });

        // 1. Impugnação ao Laudo (sempre antes de Impugnação genérica e de Laudo Pericial)
        if (/\bIMPUGNACAO\b/.test(norm) && /\b(LAUDO|PERICI|PERICIAL)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'impugnacao_laudo_autora', re: 'impugnacao_laudo_re', re2: 'impugnacao_laudo_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            return res('Impugnação ao Laudo Pericial', 4, dt ? p.polo : null, !dt, dt, null, dt ? null : 'impugnacao_laudo');
        }

        // 2. Impugnação aos Cálculos (antes de Impugnação genérica)
        if (/\bIMPUGNACAO\b/.test(norm) && /\bCALCULOS?\b/.test(norm)) {
            return res('Impugnação aos Cálculos', 2, 'Parte Exequente', false, slugCustom, textoOriginal);
        }

        // 3. Defesa à Reconvenção (antes de Reconvenção)
        if (/\b(DEFESA|CONTESTACAO|IMPUGNACAO|RESPOSTA)\b/.test(norm) && /\bRECONVENCAO\b/.test(norm)) {
            return res('Defesa à Reconvenção', 2, 'Parte Autora', false, 'defesa_reconvencao');
        }

        // 4. Reconvenção
        if (/\bRECONVENCAO\b/.test(norm)) {
            return res('Reconvenção', 2, 'Parte Ré', false, 'reconvencao');
        }

        // 5. Impugnação à Contestação / Réplica
        if (/\bREPLICA\b/.test(norm) || (/\bIMPUGNACAO\b/.test(norm) && /\b(CONTESTACAO|DEFESA|DOCUMENTOS)\b/.test(norm)) || /^IMPUGNACAO$/.test(norm)) {
            return res('Impugnação à Contestação', 2, 'Parte Autora', false, 'impugnacao_contestacao');
        }

        // 6. Ata de Audiência (antes de Petição Inicial para blindar "Ata de Audiência Inicial")
        if (/\bATA\b.*\bAUDIENCIA\b|\bAUDIENCIA\b.*\bATA\b|\bTERMO\s+DE\s+AUDIENCIA\b|\bATA\s+(DE\s+INSTRUCAO|UNA|INICIAL)\b/.test(norm)) {
            return res('Ata de Audiência', 4, null, true, 'ata_audiencia');
        }

        // 7. Petição Inicial
        if (/\b(PETICAO\s+INICIAL|EXORDIAL|PECA\s+DE\s+INGRESSO|INICIAL)\b/.test(norm) && !/\bAUDIENCIA\b/.test(norm)) {
            return res('Petição Inicial', 2, 'Parte Autora', false, 'inicial');
        }

        // 7.5. Razões Finais / Alegações Finais / Memoriais
        if (/\b(RAZOES\s+FINAIS|ALEGACOES\s+FINAIS|MEMORIAIS)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const polo = p && (p.chave === 'autora' || p.chave === 're' || p.chave === 're2') ? p.polo : null;
            return res('Razões Finais', 2, polo, !polo, 'razoes_finais');
        }

        // 8. Contrarrazões
        if (/\bCONTRARRAZOES\b|\bCONTRA[\s-]*RAZOES\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'contrarrazões_autora', re: 'contrarrazões_re', re2: 'contrarrazões_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            return res('Contrarrazões', 1, dt ? p.polo : null, !dt, dt, null, dt ? null : 'contrarrazoes');
        }

        // 9. Contraminuta (antes de Agravo para blindar "Contraminuta ao Agravo")
        if (/\bCONTRAMINUTA\b|\bCONTRA[\s-]*MINUTA\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExec = p && (p.chave === 'exequente' || p.chave === 'executada' || p.chave === 'executada2') ? p.polo : null;
            return res('Contraminuta (ao Agravo)', 1, poloExec, !poloExec, 'contraminuta_agravo');
        }

        // 10. Agravo de Petição / Agravo (exclui Instrumento, Regimental, Interno e Retido)
        if (/\bAGRAVO\b/.test(norm) && !REGEX_AGRAVO_NAO_PETICAO.test(norm)) {
            const p = _detectarPoloLivre(norm);
            let dt = null, polo = null, exigirTerc = false;
            if (p && (p.chave === 'exequente' || p.chave === 'autora')) { dt = 'agravo_peticao_exequente'; polo = 'Parte Exequente'; }
            else if (p && (p.chave === 'executada2' || p.chave === 're2')) { dt = 'agravo_peticao_executada2'; polo = 'Parte Executada'; }
            else if (p && (p.chave === 'executada' || p.chave === 're')) { dt = 'agravo_peticao_executada'; polo = 'Parte Executada'; }
            else if (p && p.chave === 'terceiro') { dt = 'agravo_peticao_terceiro'; exigirTerc = true; }
            return res('Agravo de Petição', 1, polo, !polo, dt, null, dt ? null : 'agravo_peticao', null, exigirTerc);
        }

        // 11. Recurso Ordinário (neutraliza rebaixamento sobre Tier 4 e cobre PDFs sem sumário)
        if (/\b(RECURSO\s+ORDINARIO|RO)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'recurso_autora', re: 'recurso_re', re2: 'recurso_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            return res('Recurso Ordinário', 1, dt ? p.polo : null, !dt, dt, null, dt ? null : 'recurso_ordinario');
        }

        // 12. Contestação (já após Impugnação à Contestação e Defesa à Reconvenção)
        if (/\bCONTESTACAO\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const dt = p?.chave === 're2'
                ? 'contestacao_re2'
                : (/\b(1A?\s*RE|RE\s*1|PRIMEIRA\s*RE)\b/.test(norm) ? 'contestacao' : null);
            return res('Contestação', 2, 'Parte Ré', false, dt, null, dt ? null : 'contestacao_extra');
        }

        // 13. Decisões Judiciais (Sentença, Acórdão, ED — blindado contra manifestações/recursos)
        if (!REGEX_NAO_DECISAO_JUDICIAL.test(norm)) {
            if (/\bDECISAO\b.*\bEMBARGOS\s+A\s+EXECUCAO\b/.test(norm)) {
                return res('Decisão de Embargos à Execução', 3, 'Juízo', false, 'sentenca');
            }
            if (/\bSENTENCA\b.*\bLIQUIDACAO\b/.test(norm)) {
                return res('Sentença de Liquidação', 3, 'Juízo', false, 'sentenca');
            }
            if (/\b(SENTENCA|DECISAO)\b.*\bEMBARGOS\b/.test(norm)) {
                return res('Sentença de Embargos de Declaração', 3, 'Juízo', false, 'sentenca_embargos');
            }
            if (/\bACORDAO\b/.test(norm)) {
                return res('Acórdão / Decisão TRT', 3, 'Juízo', false, 'sentenca');
            }
            if (/\bSENTENCA\b/.test(norm)) {
                return res('Sentença', 3, 'Juízo', false, 'sentenca');
            }
        }

        // 13.5. Embargos de Declaração (petição de parte; exclui Embargos à Execução, Decisão de Embargos e atos acessórios)
        if (/\bEMBARGOS\s+DE\s+DECLARACAO\b/.test(norm)
            && !/\b(EXECUCAO|MANIFESTACAO|IMPUGNACAO|CIENCIA|CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'embargos_autora', re: 'embargos_re', re2: 'embargos_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            // Mantém extratorAmbiguidade = null para evitar contrato não mapeado nos consumidores externos
            return res(
                'Documento / Manifestação', 4,
                dt ? p.polo : null, !dt,
                dt, null, null,
                'Embargos de Declaração'
            );
        }

        // 14. Laudo Complementar (antes de Laudo Pericial; exclui manifestações/ciência de parte)
        if (!REGEX_ATO_PARTE_SOBRE_LAUDO.test(norm)
            && ((/\bLAUDO\b/.test(norm) && /\b(COMPLEMENTAR|ESCLARECIMENT|ADITIVO|RETIFICADOR)\b/.test(norm))
                || /\bESCLARECIMENTOS\s+(DO\s+)?PERIT/.test(norm))) {
            return res('Laudo Complementar', 4, 'Perito', false, slugCustom, textoOriginal);
        }

        // 15. Laudo Pericial (exclui manifestações/ciência/quesitos/honorários)
        if (!REGEX_ATO_PARTE_SOBRE_LAUDO.test(norm) && /\b(LAUDO|PERICIA)\b/.test(norm)) {
            return res('Laudo Pericial', 4, 'Perito', false, 'laudo_pericial');
        }

        // 16. Documentos Frequentes (Fase 4 — neutros com sugestão destacada em "Sem indicar parte")
        if (/\b(CCT|ACT|CONVENCAO\s+COLETIVA|ACORDO\s+COLETIVO|NORMA\s+COLETIVA)\b/.test(norm)) {
            return res('CCT/ACT', 4, '', false, slugCustom, textoOriginal);
        }
        if (/\b(TRCT|TERMO\s+DE\s+RESCISAO|RESCISAO\s+CONTRATUAL)\b/.test(norm)) {
            return res('TRCT', 4, '', false, slugCustom, textoOriginal);
        }
        if (/\b(CTPS|CARTEIRA\s+DE\s+TRABALHO)\b/.test(norm)) {
            return res('CTPS', 4, '', false, slugCustom, textoOriginal);
        }
        if (/\b(HOLERITES?|CONTRACHEQUES?|CONTRA[\s-]*CHEQUES?|RECIBOS?\s+DE\s+PAGAMENTO|RECIBOS?\s+SALARIA|FICHAS?\s+FINANCEIRA)\b/.test(norm)) {
            return res('Holerite', 4, '', false, slugCustom, textoOriginal);
        }

        // 17. Manifestações e atos de parte genéricos (ex.: "Manifestação sobre o Laudo", "Ciência do Laudo")
        if (REGEX_ATO_PARTE_SOBRE_LAUDO.test(norm)) {
            return res('Documento / Manifestação', 4, null, false, slugCustom, textoOriginal, null, textoOriginal);
        }

        // 18. Fallback para nomes livres (ex.: "Cartões de Ponto", "PPP", "Atestado Médico", "Agravo de Instrumento")
        return res('Documento (Prova Pré-constituída)', 4, null, false, slugCustom, textoOriginal, null, textoOriginal);
    }

    const REGEX_SUMARIO_TIPO_BLOQUEADO = /\b(CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO|COMPROVANTE|GUIA|CUSTAS|DEPOSITO|OFICIO|MANDADO|ALVARA|EXPEDIENTE|TERMO|ATO ORDINATORIO|PUBLICACAO|EDITAL|ANEXO)\b/;
    const REGEX_SUMARIO_PREFIXO_BLOQUEADO = /^(CERTIDAO|INTIMACAO|NOTIFICACAO|COMPROVANTE|GUIA|DESPACHO|OFICIO|MANDADO|ALVARA|EXPEDIENTE|TERMO(?!\s+DE\s+(?:RESCISAO|AUDIENCIA))|PROTOCOLO|CUSTAS|DEPOSITO|ATO ORDINATORIO|PUBLICACAO|EDITAL|DISTRIBUICAO|AUTUACAO|JUNTADA|VISTA|REMESSA|DEVOLUCAO|CONCLUSAO|CAPA DO PROCESSO|SUMARIO PJE|DOCUMENTO DIVERSO|OUTROS? DOCUMENTOS?|PETICAO(?!\s+INICIAL)(\s*\(OUTRAS\))?|MANIFESTACAO|ANEXO)\b/;
    const REGEX_TERMO_ACESSORIO_ENGLOBANTE = /\b(COMPROVANTE|GUIA|CUSTAS|DEPOSITO|ADMISSIBILIDADE|PUBLICACAO|CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO|EDITAL)\b/;

    const DOC_LABELS_SUMARIO_CONFIAVEIS = new Set([
        'Petição Inicial',
        'Contestação',
        'Impugnação à Contestação',
        'Reconvenção',
        'Defesa à Reconvenção',
        'Razões Finais',
        'Recurso Ordinário',
        'Contrarrazões',
        'Agravo de Petição',
        'Contraminuta (ao Agravo)',
        'Sentença',
        'Sentença de Embargos de Declaração',
        'Sentença de Liquidação',
        'Decisão de Embargos à Execução',
        'Acórdão / Decisão TRT',
        'Ata de Audiência',
        'Laudo Pericial',
        'Laudo Complementar',
        'Impugnação ao Laudo Pericial',
        'Impugnação aos Cálculos',
        'CCT/ACT',
        'TRCT',
        'CTPS',
        'Holerite'
    ]);

    /**
     * Classifica um título extraído do Sumário PJe para uso em sugestões automáticas.
     * Aplica bloqueio por coluna Tipo, bloqueio por prefixo procedimental e allowlist estrita,
     * impedindo falsos positivos como "Comprovante de Depósito Recursal - RO" -> Recurso Ordinário.
     */
    function classificarTituloSumario(titulo, tipoColunaNorm = '') {
        const tipoNorm = _normalizarLexico(tipoColunaNorm);
        if (tipoNorm && REGEX_SUMARIO_TIPO_BLOQUEADO.test(tipoNorm)) return null;

        const norm = _normalizarLexico(titulo);
        if (!norm || norm.length < 3) return null;
        if (REGEX_SUMARIO_PREFIXO_BLOQUEADO.test(norm)) return null;
        if (REGEX_TERMO_ACESSORIO_ENGLOBANTE.test(norm)) return null;

        const cl = classificarNomeLivre(titulo);
        if (!cl) return null;

        // Allowlist: impede que o fallback genérico "Documento (Prova Pré-constituída)" gere sugestões ruidosas
        const ehEmbargosPeticao = cl.docLabel === 'Documento / Manifestação' && cl.nomeManualSugerido === 'Embargos de Declaração';
        if (!DOC_LABELS_SUMARIO_CONFIAVEIS.has(cl.docLabel) && !ehEmbargosPeticao) {
            return null;
        }
        return cl;
    }

    // Catálogo Declarativo de Peças Auto-Favoritáveis via Alfinete (SSOT extensível)
    const FAVORITOS_AUTO_CONFIG = Object.freeze([
        Object.freeze({ docTipo: 'inicial',                rotuloPadrao: 'Petição Inicial',          ativo: true }),
        Object.freeze({ docTipo: 'impugnacao_contestacao', rotuloPadrao: 'Impugnação à Contestação', ativo: true }),
        Object.freeze({ docTipo: 'laudo_pericial',         rotuloPadrao: 'Laudo Pericial',           ativo: true }),
        Object.freeze({ docTipo: 'razoes_finais',          rotuloPadrao: 'Razões Finais',            ativo: true }),
        Object.freeze({ docTipo: 'contrarrazões_autora',   rotuloPadrao: 'Contrarrazões (Autora)',   ativo: true }),
        Object.freeze({ docTipo: 'contrarrazões_re',       rotuloPadrao: 'Contrarrazões (Ré 1)',     ativo: true }),
        Object.freeze({ docTipo: 'contrarrazões_re2',      rotuloPadrao: 'Contrarrazões (Ré 2)',     ativo: true })
        // Expansão futura: bastará incluir novos descritores (ex.: CCT/ACT, Holerite) com `ativo: true`
    ]);

    const MAPA_FAVORITOS_AUTO = new Map(FAVORITOS_AUTO_CONFIG.map(cfg => [cfg.docTipo, cfg]));

    function obterRegrasFavoritosAuto() {
        return FAVORITOS_AUTO_CONFIG.filter(cfg => cfg.ativo);
    }

    /**
     * Resolve se um docTipo (canônico ou custom_* compatível) pertence às peças
     * configuradas para inclusão automática na lista de Favoritos via Alfinete.
     */
    function obterRegraFavoritoAuto(docTipo, docLabel = null) {
        if (!docTipo) return null;
        const chave = String(docTipo).trim();
        const chaveCanonica = chave.replace(/^contrarrazoes_/, 'contrarrazões_');
        const direta = MAPA_FAVORITOS_AUTO.get(chaveCanonica);
        if (direta && direta.ativo) return direta;

        // Compatibilidade com peças custom_* de backups anteriores (ex.: custom_razoes_finais)
        if (chave.startsWith('custom_')) {
            const cl = classificarNomeLivre(resolverNome(chave, docLabel));
            if (cl && cl.extratorDocTipo) {
                const viaLivre = MAPA_FAVORITOS_AUTO.get(cl.extratorDocTipo);
                if (viaLivre && viaLivre.ativo) return viaLivre;
            }
        }
        return null;
    }

    function ehElegivelFavoritoAuto(docTipo, docLabel = null) {
        return Boolean(obterRegraFavoritoAuto(docTipo, docLabel));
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
        formatarResumoFolhas,
        normalizarChaveSlug,
        gerarDocTipoCustom,
        mapearDocTipoParaClassificacao,
        classificarNomeLivre,
        classificarTituloSumario,
        FAVORITOS_AUTO_CONFIG,
        obterRegrasFavoritosAuto,
        obterRegraFavoritoAuto,
        ehElegivelFavoritoAuto
    };
})();
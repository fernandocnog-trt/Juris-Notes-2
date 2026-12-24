/* ================================================
   ai_pecas-service.js — v1.5.0 (Agravo de Instrumento)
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
        contrarrazoes_recurso_autora: 'Contrarrazões ao Recurso Principal (Autora)',
        contrarrazoes_recurso_re: 'Contrarrazões ao Recurso Principal (Ré 1)',
        contrarrazoes_recurso_re2: 'Contrarrazões ao Recurso Principal (Ré 2)',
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
        'contraminuta_agravo',
        'contrarrazoes_recurso_autora',
        'contrarrazoes_recurso_re',
        'contrarrazoes_recurso_re2'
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

    const DOC_TIPO_PARA_CLASSIFICACAO = Object.freeze({
        decisao_originaria:       Object.freeze({ docLabel: null,                                   fase: 3, poloSugerido: null,                  isPoloAmbiguo: true,  abrirEtapaPolo: false }),
        'contrarrazões_autora':   Object.freeze({ docLabel: 'Contraminuta ao Agravo',               fase: 1, poloSugerido: 'Agravado',            isPoloAmbiguo: false, abrirEtapaPolo: true }),
        contrarrazoes_autora:     Object.freeze({ docLabel: 'Contraminuta ao Agravo',               fase: 1, poloSugerido: 'Agravado',            isPoloAmbiguo: false, abrirEtapaPolo: true }),
        'contrarrazões_re':       Object.freeze({ docLabel: 'Contraminuta ao Agravo',               fase: 1, poloSugerido: 'Agravado',            isPoloAmbiguo: false, abrirEtapaPolo: true }),
        contrarrazoes_re:         Object.freeze({ docLabel: 'Contraminuta ao Agravo',               fase: 1, poloSugerido: 'Agravado',            isPoloAmbiguo: false, abrirEtapaPolo: true }),
        'contrarrazões_re2':      Object.freeze({ docLabel: 'Contraminuta ao Agravo',               fase: 1, poloSugerido: 'Agravado',            isPoloAmbiguo: false, abrirEtapaPolo: true }),
        contrarrazoes_re2:        Object.freeze({ docLabel: 'Contraminuta ao Agravo',               fase: 1, poloSugerido: 'Agravado',            isPoloAmbiguo: false, abrirEtapaPolo: true }),
        contraminuta_agravo:      Object.freeze({ docLabel: 'Contraminuta ao Agravo',               fase: 1, poloSugerido: 'Agravado',            isPoloAmbiguo: false, abrirEtapaPolo: true }),
        inicial:                  Object.freeze({ docLabel: 'Recurso Ordinário (Trancado)',         fase: 2, poloSugerido: 'Agravante',           isPoloAmbiguo: false, abrirEtapaPolo: true }),
        agravo_peticao_trancado:      Object.freeze({ docLabel: 'Agravo de Petição (Trancado)',         fase: 2, poloSugerido: 'Agravante',                isPoloAmbiguo: false, abrirEtapaPolo: true }),
        contrarrazoes_recurso_autora: Object.freeze({ docLabel: 'Prova Documental Genérica',            fase: 4, poloSugerido: 'Parte Autora / Agravante', isPoloAmbiguo: false, abrirEtapaPolo: true, nomeManualSugerido: 'Contrarrazões ao Recurso Principal' }),
        contrarrazoes_recurso_re:     Object.freeze({ docLabel: 'Prova Documental Genérica',            fase: 4, poloSugerido: 'Parte Ré / Agravada',      isPoloAmbiguo: false, abrirEtapaPolo: true, nomeManualSugerido: 'Contrarrazões ao Recurso Principal' }),
        contrarrazoes_recurso_re2:    Object.freeze({ docLabel: 'Prova Documental Genérica',            fase: 4, poloSugerido: 'Parte Ré / Agravada',      isPoloAmbiguo: false, abrirEtapaPolo: true, nomeManualSugerido: 'Contrarrazões ao Recurso Principal' }),
        agravo_peticao_exequente: Object.freeze({ docLabel: 'Agravo de Petição (Trancado)',         fase: 2, poloSugerido: 'Agravante',           isPoloAmbiguo: false, abrirEtapaPolo: true }),
        agravo_peticao_executada: Object.freeze({ docLabel: 'Agravo de Petição (Trancado)',         fase: 2, poloSugerido: 'Agravante',           isPoloAmbiguo: false, abrirEtapaPolo: true }),
        agravo_peticao_terceiro:  Object.freeze({ docLabel: 'Agravo de Petição (Trancado)',         fase: 2, poloSugerido: null,                  isPoloAmbiguo: true,  abrirEtapaPolo: true, exigirTerceiroHint: true }),
        embargos_declaracao:      Object.freeze({ docLabel: 'Prova Documental Genérica',            fase: 4, poloSugerido: null,                  isPoloAmbiguo: true,  abrirEtapaPolo: true, nomeManualSugerido: 'Embargos de Declaração' }),
        certidao_intimacao:       Object.freeze({ docLabel: 'Certidão de Intimação/Prazo',          fase: 4, poloSugerido: 'Secretaria',          isPoloAmbiguo: false, abrirEtapaPolo: true }),
        guia_preparo:             Object.freeze({ docLabel: 'Guia de Recolhimento (Custas/GFIP)',   fase: 4, poloSugerido: 'Agravante',           isPoloAmbiguo: false, abrirEtapaPolo: true }),
        comprovante_bancario:     Object.freeze({ docLabel: 'Comprovante Bancário',                 fase: 4, poloSugerido: 'Agravante',           isPoloAmbiguo: false, abrirEtapaPolo: true }),
        procuracao_mandato:       Object.freeze({ docLabel: 'Procuração / Substabelecimento',       fase: 4, poloSugerido: null,                  isPoloAmbiguo: true,  abrirEtapaPolo: true }),
        manifestacao_parte:       Object.freeze({ docLabel: 'Manifestações das Partes',             fase: 4, poloSugerido: null,                  isPoloAmbiguo: true,  abrirEtapaPolo: true }),
        contestacao:              Object.freeze({ docLabel: 'Prova Documental Genérica',            fase: 4, poloSugerido: 'Parte Ré / Agravada', isPoloAmbiguo: false, abrirEtapaPolo: true, nomeManualSugerido: 'Contestação' }),
        contestacao_re2:          Object.freeze({ docLabel: 'Prova Documental Genérica',            fase: 4, poloSugerido: 'Parte Ré / Agravada', isPoloAmbiguo: false, abrirEtapaPolo: true, nomeManualSugerido: 'Contestação' })
    });

    /**
     * SSOT de normalização de slug (preserva formato snake_case com '_' compatível com backups existentes
     * e com JurisPecas.resolverNome()). Consumido por ai_interaction-tools.js e pelo classificador léxico.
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
        if (/\bEXEQUENTE\b/.test(norm)) return { chave: 'exequente', poloFlex: 'Parte Exequente' };
        if (/\bEXECUTAD[AO]S?\b/.test(norm)) return { chave: 'executada', poloFlex: 'Parte Executada' };
        if (/\bTERCEIR[AO]\b/.test(norm)) return { chave: 'terceiro', poloFlex: null };
        if (/\b(2A?\s*RE|RE\s*2|SEGUNDA\s*RE|2A?\s*RECLAMAD[AO]|RECLAMAD[AO]\s*2|2A?\s*AGRAVANTE|2A?\s*AGRAVAD[AO]|2A?\s*RECORRENTE)\b/.test(norm)) {
            return { chave: 're2', poloFlex: 'Parte Ré / Agravada' };
        }
        if (/\b(AUTOR[A]?|RECLAMANTE|PARTE\s+AUTORA|OBREIR[AO])\b/.test(norm)) {
            return { chave: 'autora', poloFlex: 'Parte Autora / Agravante' };
        }
        if (/\b(1A?\s*RE|RE\s*1|PRIMEIRA\s*RE|RE|REU|RECLAMAD[AO]S?|PARTE\s+RE|EMPREGADOR[A]?|EMPRESA)\b/.test(norm)) {
            return { chave: 're', poloFlex: 'Parte Ré / Agravada' };
        }
        if (/\bAGRAVANTE\b/.test(norm)) return { chave: 'agravante', poloFlex: 'Parte Autora / Agravante' };
        if (/\bAGRAVAD[AO]\b/.test(norm)) return { chave: 'agravado', poloFlex: 'Parte Ré / Agravada' };
        if (/\b(SECRETARIA|ESCRIV|DIRETOR[A]?\s+DE\s+SECRETARIA)\b/.test(norm)) return { chave: 'secretaria', poloFlex: 'Secretaria' };
        if (/\b(JUIZ[AO]?|TRIBUNAL|TRT|RELATOR[A]?|MAGISTRAD[AO])\b/.test(norm)) return { chave: 'juizo', poloFlex: 'Juízo / Tribunal' };
        if (/\bPERIT[AO]\b/.test(norm)) return { chave: 'perito', poloFlex: 'Perito' };
        return null;
    }

    function mapearDocTipoParaClassificacao(docTipo, docLabel = null) {
        if (!docTipo) return null;
        const chave = String(docTipo).trim();
        if (DOC_TIPO_PARA_CLASSIFICACAO[chave]) {
            const base = DOC_TIPO_PARA_CLASSIFICACAO[chave];
            return {
                nomeManualSugerido: null,
                exigirTerceiroHint: false,
                ...base
            };
        }
        if (chave.startsWith('custom_')) {
            return {
                docLabel: 'Prova Documental Genérica',
                fase: 4,
                poloSugerido: null,
                isPoloAmbiguo: false,
                abrirEtapaPolo: true,
                nomeManualSugerido: resolverNome(chave, docLabel),
                exigirTerceiroHint: false
            };
        }
        return null;
    }

    const REGEX_ATO_PARTE_MANIFESTACAO = /\b(MANIFESTACAO|CIENCIA|CONCORDANCIA|DISCORDANCIA)\b/;
    const REGEX_NAO_DECISAO_AI         = /\b(MANIFESTACAO|CIENCIA|CONCORDANCIA|DISCORDANCIA|CONTRAMINUTA|CONTRARRAZOES|CERTIDAO|INTIMACAO|NOTIFICACAO|PUBLICACAO|EXPEDIENTE|EDITAL|GUIA|COMPROVANTE|CUSTAS|DEPOSITO|PROCURACAO)\b/;
    const REGEX_NAO_RECURSO_AI         = /\b(MANIFESTACAO|CIENCIA|CONCORDANCIA|DISCORDANCIA|CERTIDAO|INTIMACAO|NOTIFICACAO|PUBLICACAO|EXPEDIENTE|EDITAL|DESPACHO|DECISAO|SENTENCA|ACORDAO|GUIA|COMPROVANTE|CUSTAS|DEPOSITO|PROCURACAO)\b/;
    const POLOS_VALIDOS_PROCURACAO     = new Set(['autora', 're', 're2', 'agravante', 'agravado', 'exequente', 'executada']);
    const POLOS_VALIDOS_MANIFESTACAO   = new Set(['autora', 're', 're2', 'agravante', 'agravado', 'exequente', 'executada', 'juizo', 'secretaria']);

    /**
     * Classificador léxico sob medida para Marcadores Favoritos no Módulo AI (Agravo de Instrumento).
     * Respeita os 18 rótulos exatos de DOC_CONFIG do AI, a flag abrirEtapaPolo e o isolamento
     * do alias herdado 'inicial' (= Recurso Ordinário Trancado, nunca Petição Inicial).
     */
    function classificarNomeLivre(nomeOriginal) {
        const textoOriginal = String(nomeOriginal || '').replace(/\s+/g, ' ').trim();
        if (!textoOriginal) return null;

        const norm = _normalizarLexico(textoOriginal);
        const slugCustom = gerarDocTipoCustom(textoOriginal) || 'custom';
        const res = (
            docLabel, fase, poloSugerido, isPoloAmbiguo,
            extratorDocTipo, extratorDocLabel = null, extratorAmbiguidade = null,
            nomeManualSugerido = null, abrirEtapaPolo = true, exigirTerceiroHint = false
        ) => ({
            docLabel, fase, poloSugerido, isPoloAmbiguo, abrirEtapaPolo,
            nomeManualSugerido, exigirTerceiroHint,
            extratorDocTipo, extratorDocLabel, extratorAmbiguidade
        });

        // 1. Contraminuta ao Agravo e Contrarrazões ao Recurso Principal (sempre antes de Agravo e Recurso)
        if (/\bCONTRAMINUTA\b|\bCONTRA[\s-]*MINUTA\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'contrarrazões_autora', re: 'contrarrazões_re', re2: 'contrarrazões_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            return res('Contraminuta ao Agravo', 1, 'Agravado', false, dt, null, dt ? null : 'contraminuta');
        }
        if (/\bCONTRARRAZOES\b|\bCONTRA[\s-]*RAZOES\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'contrarrazoes_recurso_autora', re: 'contrarrazoes_recurso_re', re2: 'contrarrazoes_recurso_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            return res('Prova Documental Genérica', 4, p?.poloFlex || null, !p?.poloFlex, dt, null, dt ? null : 'contrarrazoes_recurso', 'Contrarrazões ao Recurso Principal');
        }

        // 2. Decisões de Admissibilidade, Denegatória, Monocrática e Acórdão (antes de RO/AP para blindar "Despacho Denegatório de RO")
        if (!REGEX_NAO_DECISAO_AI.test(norm)) {
            if (/\bDENEGATORI[AO]\b/.test(norm) || (/\b(DESPACHO|DECISAO|JUIZO)\b/.test(norm) && /\b(DENEGAT|TRANCAD|INADMISSIB|NEG[AO]\w*\s+SEGUIMENTO|NAO\s+RECEB)\b/.test(norm))) {
                return res('Despacho Denegatório (1ª Instância)', 3, 'Juízo', false, 'sentenca');
            }
            if (/\bADMISSIBILIDADE\b/.test(norm) && /\b(DESPACHO|DECISAO|JUIZO)\b/.test(norm)) {
                return res('Despacho de Admissibilidade', 3, 'Juízo', false, 'sentenca');
            }
            if (/\bMONOCRATICA\b/.test(norm)) {
                return res('Decisão Monocrática do Relator', 3, 'Tribunal', false, 'decisao_originaria');
            }
            if (/\bACORDAO\b/.test(norm) && !/\b(RECURSO|AGRAVO)\b/.test(norm)) {
                return res('Acórdão do Colegiado (TRT)', 3, 'Tribunal', false, 'decisao_originaria');
            }
        }

        // 3. Agravo de Instrumento (Fase 1)
        if (!REGEX_NAO_RECURSO_AI.test(norm) && /\b(AGRAVO\s+DE\s+INSTRUMENTO|AIRR|AI)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'recurso_autora', re: 'recurso_re', re2: 'recurso_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            return res('Agravo de Instrumento', 1, 'Agravante', false, dt, null, dt ? null : 'agravo_instrumento');
        }

        // 4. Agravo de Petição Trancado (Fase 2 — antes de Agravo genérico)
        if (!REGEX_NAO_RECURSO_AI.test(norm) && /\b(AGRAVO\s+DE\s+PETICAO|AP\s+TRANCAD)\b/.test(norm)) {
            return res('Agravo de Petição (Trancado)', 2, 'Agravante', false, 'agravo_peticao_trancado');
        }

        // 5. Recurso Ordinário Trancado (Fase 2 — chave 'inicial' no AI; jamais captura "Petição Inicial")
        if (!REGEX_NAO_RECURSO_AI.test(norm) && /\b(RECURSO\s+ORDINARIO|RO|RECURSO\s+TRANCAD)\b/.test(norm)) {
            return res('Recurso Ordinário (Trancado)', 2, 'Agravante', false, 'inicial');
        }

        // 6. Agravo genérico (exclui Regimental, Interno e Retido)
        if (!REGEX_NAO_RECURSO_AI.test(norm) && /\bAGRAVO\b/.test(norm) && !/\b(REGIMENTAL|INTERNO|RETIDO)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const mapa = { autora: 'recurso_autora', re: 'recurso_re', re2: 'recurso_re2' };
            const dt = p && mapa[p.chave] ? mapa[p.chave] : null;
            return res('Agravo de Instrumento', 1, 'Agravante', false, dt, null, dt ? null : 'agravo_instrumento');
        }

        // 7. Embargos de Declaração (Decisão de ED -> Fase 3 abrirEtapaPolo: false | Petição de ED -> Fase 4)
        if (!REGEX_ATO_PARTE_MANIFESTACAO.test(norm) && /\b(EMBARGOS\s+DE\s+DECLARACAO|EMBARGOS\s+DECLARATORIOS|ED)\b/.test(norm)) {
            if (/\b(DECISAO|SENTENCA)\b/.test(norm)) {
                return res(null, 3, null, true, 'decisao_originaria', null, null, null, false);
            }
            const p = _detectarPoloLivre(norm);
            return res('Prova Documental Genérica', 4, p?.poloFlex || null, !p?.poloFlex, 'embargos_declaracao', null, null, textoOriginal);
        }

        // 8. Decisões Originárias / Interlocutórias / Sentença (Fase 3)
        if (!REGEX_NAO_DECISAO_AI.test(norm)) {
            if (/\bINTERLOCUTORI[AO]\b/.test(norm)) {
                return res('Outras Decisões Interlocutórias', 3, 'Tribunal', false, 'decisao_originaria');
            }
            if (/\b(SENTENCA|DECISAO\s+ORIGINARIA|DECISAO)\b/.test(norm)) {
                return res(null, 3, null, true, 'decisao_originaria', null, null, null, false);
            }
        }

        // 9. Provas de Pressupostos — Fase 4 (blindadas contra Manifestação/Ciência sobre preparo ou intimação)
        if (!REGEX_ATO_PARTE_MANIFESTACAO.test(norm)) {
            if (/\b(COMPROVANTE|RECIBO\s+BANCARI|PIX|BOLETO\s+PAGO|SEGURO\s+GARANTIA|APOLICE|FIANCA\s+BANCARIA)\b/.test(norm) && !/\b(GUIA|GRU|GFIP)\b/.test(norm)) {
                return res('Comprovante Bancário', 4, 'Agravante', false, 'comprovante_bancario');
            }
            if (/\b(GUIA|GRU|GFIP|CUSTAS|DEPOSITO\s+RECURSAL|PREPARO|DARF)\b/.test(norm)) {
                return res('Guia de Recolhimento (Custas/GFIP)', 4, 'Agravante', false, 'guia_preparo');
            }
            if (/\bCERTIDAO\b.*\bPUBLICACAO\b|\bPUBLICACAO\b.*\b(DEJT|DIARIO|CERTIDAO)\b|\bDEJT\b/.test(norm)) {
                return res('Certidão de Publicação', 4, 'Secretaria', false, 'certidao_intimacao');
            }
            if (/\b(CERTIDAO\s+DE\s+INTIMACAO|INTIMACAO|CERTIDAO\s+DE\s+PRAZO|CERTIDAO\s+DE\s+TEMPESTIVIDADE|EXPEDIENTE\s+DE\s+INTIMACAO)\b/.test(norm)) {
                return res('Certidão de Intimação/Prazo', 4, 'Secretaria', false, 'certidao_intimacao');
            }
            if (/\b(PROCURACAO|SUBSTABELECIMENTO|MANDATO|CARTA\s+DE\s+PREPOSICAO)\b/.test(norm)) {
                const p = _detectarPoloLivre(norm);
                const poloValido = (p && POLOS_VALIDOS_PROCURACAO.has(p.chave)) ? p.poloFlex : null;
                return res('Procuração / Substabelecimento', 4, poloValido, !poloValido, 'procuracao_mandato');
            }
            if (/\b(ATO\s+ORDINATORIO|ATOS?\s+DA\s+SECRETARIA|TERMO\s+DE|CERTIDAO)\b/.test(norm)) {
                return res('Atos da Secretaria / Termos', 4, 'Secretaria', false, slugCustom, textoOriginal);
            }
            if (/\b(DOCUMENTOS?\s+DO\s+JUIZO|OFICIO\s+DO\s+JUIZO|ALVARA|MANDADO)\b/.test(norm)) {
                return res('Documentos do Juízo', 4, 'Juízo', false, slugCustom, textoOriginal);
            }
        }

        // 10. Manifestações e atos de parte genéricos (inclui "Manifestação sobre Preparo/Intimação/Decisão")
        if (REGEX_ATO_PARTE_MANIFESTACAO.test(norm) || /\b(PETICAO\s+DE|ESCLARECIMENTOS)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloValido = (p && POLOS_VALIDOS_MANIFESTACAO.has(p.chave)) ? p.poloFlex : null;
            return res('Manifestações das Partes', 4, poloValido, !poloValido, 'manifestacao_parte');
        }

        // 11. Fallback para nomes livres (ex.: "Petição Inicial", "Contestação", "Justiça Gratuita", "Holerite")
        const pLivre = _detectarPoloLivre(norm);
        return res('Prova Documental Genérica', 4, pLivre?.poloFlex || null, false, slugCustom, textoOriginal, null, textoOriginal);
    }

    // Classificador estrito para títulos oriundos do Sumário PJe (calibrado ao rito do Agravo de Instrumento):
    // bloqueia notificações, intimações soltas, certidões/despachos/termos administrativos genéricos e
    // comprovantes não financeiros, mas libera provas legítimas de admissibilidade e mérito recursal do AI.
    const REGEX_SUMARIO_TIPO_BLOQUEADO_AI = /\b(INTIMACAO|NOTIFICACAO|OFICIO|MANDADO|ALVARA|EXPEDIENTE|TERMO|ATO ORDINATORIO|EDITAL|ANEXO)\b/;
    const REGEX_SUMARIO_PREFIXO_BLOQUEADO_AI = /^(INTIMACAO|NOTIFICACAO|OFICIO|MANDADO|ALVARA|EXPEDIENTE|TERMO|PROTOCOLO|ATO ORDINATORIO|EDITAL|DISTRIBUICAO|AUTUACAO|JUNTADA|VISTA|REMESSA|DEVOLUCAO|CONCLUSAO|CAPA DO PROCESSO|SUMARIO PJE|DOCUMENTO DIVERSO|OUTROS? DOCUMENTOS?|PETICAO(\s*\(OUTRAS\))?|MANIFESTACAO|ANEXO|CERTIDAO(?!\s+DE\s+(?:PUBLICACAO|INTIMACAO|PRAZO|TEMPESTIVIDADE))|DESPACHO(?!\s+(?:DENEGATORI|DE\s+ADMISSIBILIDADE|DE\s+INADMISSIBILIDADE))|DECISAO(?!\s+(?:DENEGATORI|DE\s+ADMISSIBILIDADE|DE\s+INADMISSIBILIDADE|MONOCRATICA|INTERLOCUTORIA|ORIGINARIA|DE\s+EMBARGOS|DOS\s+EMBARGOS))|COMPROVANTE(?!\s+(?:BANCARI|DE\s+(?:PAGAMENTO|DEPOSITO|RECOLHIMENTO|CUSTAS|PREPARO|TRANSFERENCIA|PIX|BOLETO)))|GUIA(?!\s+(?:DE\s+(?:CUSTAS|DEPOSITO|RECOLHIMENTO|PREPARO)|GRU|GFIP|DARF)))\b/;

    const DOC_LABELS_SUMARIO_CONFIAVEIS_AI = new Set([
        'Agravo de Instrumento',
        'Contraminuta ao Agravo',
        'Recurso Ordinário (Trancado)',
        'Agravo de Petição (Trancado)',
        'Despacho Denegatório (1ª Instância)',
        'Despacho de Admissibilidade',
        'Decisão Monocrática do Relator',
        'Acórdão do Colegiado (TRT)',
        'Outras Decisões Interlocutórias',
        'Certidão de Publicação',
        'Certidão de Intimação/Prazo',
        'Guia de Recolhimento (Custas/GFIP)',
        'Comprovante Bancário',
        'Procuração / Substabelecimento'
    ]);

    /**
     * Classifica um título extraído do Sumário PJe para uso em sugestões automáticas no módulo AI.
     * Mantém a flag `abrirEtapaPolo` e impede falsos positivos de atos procedimentais genéricos.
     */
    function classificarTituloSumario(titulo, tipoColunaNorm = '') {
        const tipoNorm = _normalizarLexico(tipoColunaNorm);
        if (tipoNorm && REGEX_SUMARIO_TIPO_BLOQUEADO_AI.test(tipoNorm)) return null;

        const norm = _normalizarLexico(titulo);
        if (!norm || norm.length < 3) return null;
        if (REGEX_SUMARIO_PREFIXO_BLOQUEADO_AI.test(norm)) return null;

        const cl = classificarNomeLivre(titulo);
        if (!cl) return null;

        const ehDecisaoOriginaria = cl.docLabel === null && cl.fase === 3 && cl.extratorDocTipo === 'decisao_originaria';
        const ehEmbargosPeticao = cl.docLabel === 'Prova Documental Genérica' && cl.extratorDocTipo === 'embargos_declaracao';
        const ehContrarrazoesPrincipal = cl.docLabel === 'Prova Documental Genérica' && cl.nomeManualSugerido === 'Contrarrazões ao Recurso Principal';

        if (!DOC_LABELS_SUMARIO_CONFIAVEIS_AI.has(cl.docLabel)
            && !ehDecisaoOriginaria
            && !ehEmbargosPeticao
            && !ehContrarrazoesPrincipal) {
            return null;
        }
        return cl;
    }

    // Catálogo Declarativo de Peças Auto-Favoritáveis via Alfinete — Módulo AI (Opção A: peças-tronco sem FAB dedicado)
    const FAVORITOS_AUTO_CONFIG = Object.freeze([
        Object.freeze({ docTipo: 'decisao_originaria',           rotuloPadrao: 'Sentença / Decisão Originária',              ativo: true }),
        Object.freeze({ docTipo: 'inicial',                      rotuloPadrao: 'Recurso Ordinário Trancado',                 ativo: true }),
        Object.freeze({ docTipo: 'agravo_peticao_trancado',      rotuloPadrao: 'Agravo de Petição Trancado',                 ativo: true }),
        Object.freeze({ docTipo: 'contrarrazões_autora',         rotuloPadrao: 'Contraminuta (Autora)',                      ativo: true, aliases: Object.freeze(['contrarrazoes_autora']) }),
        Object.freeze({ docTipo: 'contrarrazões_re',             rotuloPadrao: 'Contraminuta (Ré 1)',                        ativo: true, aliases: Object.freeze(['contrarrazoes_re']) }),
        Object.freeze({ docTipo: 'contrarrazões_re2',            rotuloPadrao: 'Contraminuta (Ré 2)',                        ativo: true, aliases: Object.freeze(['contrarrazoes_re2']) }),
        Object.freeze({ docTipo: 'contrarrazoes_recurso_autora', rotuloPadrao: 'Contrarrazões ao Recurso Principal (Autora)', ativo: true }),
        Object.freeze({ docTipo: 'contrarrazoes_recurso_re',     rotuloPadrao: 'Contrarrazões ao Recurso Principal (Ré 1)',   ativo: true }),
        Object.freeze({ docTipo: 'contrarrazoes_recurso_re2',    rotuloPadrao: 'Contrarrazões ao Recurso Principal (Ré 2)',   ativo: true }),
        Object.freeze({ docTipo: 'embargos_declaracao',          rotuloPadrao: 'Embargos de Declaração',                     ativo: true }),
        // Provas de pressupostos preparadas para eventual ativação futura (`ativo: true`)
        Object.freeze({ docTipo: 'certidao_intimacao',           rotuloPadrao: 'Certidão de Intimação / Publicação',         ativo: false }),
        Object.freeze({ docTipo: 'guia_preparo',                 rotuloPadrao: 'Guia de Preparo (Custas / Depósito / GFIP)', ativo: false }),
        Object.freeze({ docTipo: 'comprovante_bancario',         rotuloPadrao: 'Comprovante Bancário / Seguro Garantia',     ativo: false }),
        Object.freeze({ docTipo: 'procuracao_mandato',           rotuloPadrao: 'Procuração / Substabelecimento',             ativo: false })
    ]);

    const MAPA_FAVORITOS_AUTO = new Map();
    FAVORITOS_AUTO_CONFIG.forEach(cfg => {
        MAPA_FAVORITOS_AUTO.set(cfg.docTipo, cfg);
        if (Array.isArray(cfg.aliases)) {
            cfg.aliases.forEach(alias => MAPA_FAVORITOS_AUTO.set(alias, cfg));
        }
    });

    function obterRegrasFavoritosAuto() {
        return FAVORITOS_AUTO_CONFIG.filter(cfg => cfg.ativo);
    }

    /**
     * Resolve se um docTipo (canônico, alias sem acento ou custom_* compatível) pertence às peças
     * configuradas para inclusão automática na lista de Favoritos via Alfinete no Módulo AI.
     */
    function obterRegraFavoritoAuto(docTipo, docLabel = null) {
        if (!docTipo) return null;
        const chave = String(docTipo).trim();
        const direta = MAPA_FAVORITOS_AUTO.get(chave);
        if (direta && direta.ativo) return direta;

        // Compatibilidade com peças custom_* de backups anteriores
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
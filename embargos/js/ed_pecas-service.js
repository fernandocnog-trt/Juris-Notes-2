/* ================================================
   ed_pecas-service.js — v1.3.0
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
        razoes_finais: 'Razões Finais',
        audiencia_instrucao: 'Audiência de Instrução',
        ata_audiencia: 'Ata de Audiência',
        sentenca_primeiro_grau: 'Sentença de 1º Grau (Origem)',
        laudo_pericial: 'Laudo Pericial',
        impugnacao_laudo: 'Impugnação ao Laudo Pericial',
        atos_secretaria: 'Atos da Secretaria / Certidões',
        despacho_intimacao: 'Despacho de Intimação (Contraditório)'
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

    // Mapeamento de peças secundárias (ED) respeitando as 4 fases metodológicas dos Embargos de Declaração
    const DOC_TIPO_PARA_CLASSIFICACAO = Object.freeze({
        embargos:               Object.freeze({ docLabel: 'Embargos de Declaração',         fase: 1, poloFixo: null,                  aceitaPoloPeca: true }),
        contraminuta:           Object.freeze({ docLabel: 'Contraminuta aos EDs',           fase: 1, poloFixo: null,                  aceitaPoloPeca: true }),
        recurso_ordinario:      Object.freeze({ docLabel: 'Recurso Ordinário',              fase: 2, poloFixo: null,                  aceitaPoloPeca: true }),
        contrarrazoes:          Object.freeze({ docLabel: 'Contrarrazões ao RO',            fase: 2, poloFixo: null,                  aceitaPoloPeca: true }),
        peticao_inicial:        Object.freeze({ docLabel: 'Petição Inicial',                fase: 2, poloFixo: 'Parte Autora',        aceitaPoloPeca: false }),
        contestacao:            Object.freeze({ docLabel: 'Contestação',                    fase: 2, poloFixo: 'Parte Ré',            aceitaPoloPeca: false }),
        impugnacao_contestacao: Object.freeze({ docLabel: 'Impugnação à Contestação',       fase: 2, poloFixo: 'Parte Autora',        aceitaPoloPeca: false }),
        reconvencao:            Object.freeze({ docLabel: 'Reconvenção',                    fase: 2, poloFixo: 'Parte Ré',            aceitaPoloPeca: false }),
        defesa_reconvencao:     Object.freeze({ docLabel: 'Defesa à Reconvenção',           fase: 2, poloFixo: 'Parte Autora',        aceitaPoloPeca: false }),
        razoes_finais:          Object.freeze({ docLabel: 'Razões Finais',                  fase: 2, poloFixo: null,                  aceitaPoloPeca: true }),
        audiencia_instrucao:    Object.freeze({ docLabel: 'Audiência de Instrução',         fase: 2, poloFixo: null,                  aceitaPoloPeca: true }),
        sentenca_primeiro_grau: Object.freeze({ docLabel: 'Sentença de 1º Grau (Origem)',   fase: 3, poloFixo: 'Juízo',               aceitaPoloPeca: false }),
        ata_audiencia:          Object.freeze({ docLabel: 'Ata de Audiência',               fase: 4, poloFixo: null,                  aceitaPoloPeca: true }),
        laudo_pericial:         Object.freeze({ docLabel: 'Laudo Pericial',                 fase: 4, poloFixo: 'Perito',              aceitaPoloPeca: false }),
        impugnacao_laudo:       Object.freeze({ docLabel: 'Impugnação ao Laudo Pericial',   fase: 4, poloFixo: null,                  aceitaPoloPeca: true }),
        atos_secretaria:        Object.freeze({ docLabel: 'Atos da Secretaria / Certidões', fase: 4, poloFixo: 'Auxiliar da Justiça', aceitaPoloPeca: false }),
        despacho_intimacao:     Object.freeze({ docLabel: 'Decisão / Despacho (Andamento)', fase: 4, poloFixo: 'Juízo',               aceitaPoloPeca: false })
    });

    /**
     * SSOT de normalização de slug (preserva formato snake_case com '_' compatível com backups existentes
     * e com JurisPecas.resolverNome()). Consumido por ed_interaction-tools.js e pelo classificador léxico.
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
     * Converte o polo armazenado no Alfinete ED ('Comum', 'Parte Ré 2', etc.)
     * para o rótulo compatível com os chips do Popup de Classificação ('Parte Ré', etc.).
     */
    function _normalizarPoloParaPopup(polo) {
        const p = normalizarPolo(polo);
        if (p === 'Comum') return null;
        if (p === 'Parte Ré 2') return 'Parte Ré';
        return p;
    }

    function mapearDocTipoParaClassificacao(docTipo, docLabel = null, polo = 'Comum') {
        if (!docTipo) return null;
        const chave = String(docTipo).trim();
        const cfg = DOC_TIPO_PARA_CLASSIFICACAO[chave];
        if (cfg) {
            const poloSugerido = cfg.aceitaPoloPeca ? _normalizarPoloParaPopup(polo) : cfg.poloFixo;
            return {
                docLabel: cfg.docLabel,
                fase: cfg.fase,
                poloSugerido,
                isPoloAmbiguo: poloSugerido === null,
                nomeManualSugerido: null,
                exigirTerceiroHint: false
            };
        }
        if (chave.startsWith('custom_')) {
            return {
                docLabel: 'Documento (Prova Pré-constituída)',
                fase: 4,
                poloSugerido: _normalizarPoloParaPopup(polo),
                isPoloAmbiguo: false,
                nomeManualSugerido: resolverNome(chave, docLabel),
                exigirTerceiroHint: false
            };
        }
        return null;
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
        if (/\bEXEQUENTE\b/.test(norm)) return { chave: 'exequente', poloPopup: 'Parte Exequente', poloExtrator: 'Comum' };
        if (/\bEXECUTAD[AO]S?\b/.test(norm)) return { chave: 'executada', poloPopup: 'Parte Executada', poloExtrator: 'Comum' };
        if (/\bTERCEIR[AO]\b/.test(norm)) return { chave: 'terceiro', poloPopup: null, poloExtrator: 'Comum' };
        if (/\b(2A?\s*RE|RE\s*2|SEGUNDA\s*RE|2A?\s*RECLAMAD[AO]|RECLAMAD[AO]\s*2|2A?\s*RECORRENTE|2A?\s*EMBARGANTE)\b/.test(norm)) {
            return { chave: 're2', poloPopup: 'Parte Ré', poloExtrator: 'Parte Ré 2' };
        }
        if (/\b(AUTOR[A]?|RECLAMANTE|PARTE\s+AUTORA|OBREIR[AO])\b/.test(norm)) {
            return { chave: 'autora', poloPopup: 'Parte Autora', poloExtrator: 'Parte Autora' };
        }
        if (/\b(1A?\s*RE|RE\s*1|PRIMEIRA\s*RE|RE|REU|RECLAMAD[AO]S?|PARTE\s+RE|EMPREGADOR[A]?|EMPRESA)\b/.test(norm)) {
            return { chave: 're', poloPopup: 'Parte Ré', poloExtrator: 'Parte Ré' };
        }
        return null;
    }

    const REGEX_ATO_PARTE_SOBRE_LAUDO = /\b(MANIFESTACAO|CIENCIA|CONCORDANCIA|DISCORDANCIA|QUESITOS|HONORARIOS)\b/;
    const REGEX_AGRAVO_NAO_PETICAO    = /\b(INSTRUMENTO|REGIMENTAL|INTERNO|RETIDO)\b/;
    const REGEX_NAO_DECISAO_JUDICIAL  = /\b(MANIFESTACAO|CIENCIA|RECURSO|CONTRARRAZOES|CONTRAMINUTA|IMPUGNACAO|PETICAO|CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO|PUBLICACAO|EXPEDIENTE|COMPROVANTE|GUIA|DEPOSITO|EDITAL)\b/;

    /**
     * Classificador léxico leve para nomes livres de Marcadores Favoritos no painel ED.
     * Ciente de polo separado (`extratorPolo`) e alinhado às 4 fases metodológicas dos Embargos.
     */
    function classificarNomeLivre(nomeOriginal) {
        const textoOriginal = String(nomeOriginal || '').replace(/\s+/g, ' ').trim();
        if (!textoOriginal) return null;

        const norm = _normalizarLexico(textoOriginal);
        const slugCustom = gerarDocTipoCustom(textoOriginal) || 'custom';
        const res = (
            docLabel, fase, poloSugerido, isPoloAmbiguo,
            extratorDocTipo, extratorPolo = 'Comum', extratorDocLabel = null,
            extratorAmbiguidade = null, nomeManualSugerido = null, exigirTerceiroHint = false
        ) => ({
            docLabel, fase, poloSugerido, isPoloAmbiguo, nomeManualSugerido,
            exigirTerceiroHint, extratorDocTipo, extratorPolo, extratorDocLabel, extratorAmbiguidade
        });

        // 1. Impugnação ao Laudo (antes de Impugnação genérica e de Laudo Pericial)
        if (/\bIMPUGNACAO\b/.test(norm) && /\b(LAUDO|PERICI|PERICIAL)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExt = p && ['autora', 're', 're2'].includes(p.chave) ? p.poloExtrator : null;
            return res('Impugnação ao Laudo Pericial', 4, p?.poloPopup || null, !p?.poloPopup, 'impugnacao_laudo', poloExt, null, poloExt ? null : 'impugnacao_laudo_polo');
        }

        // 2. Impugnação aos Cálculos (Fase 1 no ED)
        if (/\bIMPUGNACAO\b/.test(norm) && /\bCALCULOS?\b/.test(norm)) {
            return res('Impugnação aos Cálculos', 1, 'Parte Exequente', false, slugCustom, 'Comum', textoOriginal);
        }

        // 3. Defesa à Reconvenção (antes de Reconvenção)
        if (/\b(DEFESA|CONTESTACAO|IMPUGNACAO|RESPOSTA)\b/.test(norm) && /\bRECONVENCAO\b/.test(norm)) {
            return res('Defesa à Reconvenção', 2, 'Parte Autora', false, 'defesa_reconvencao', 'Parte Autora');
        }

        // 4. Reconvenção
        if (/\bRECONVENCAO\b/.test(norm)) {
            return res('Reconvenção', 2, 'Parte Ré', false, 'reconvencao', 'Parte Ré');
        }

        // 5. Impugnação à Contestação / Réplica
        if (/\bREPLICA\b/.test(norm) || (/\bIMPUGNACAO\b/.test(norm) && /\b(CONTESTACAO|DEFESA|DOCUMENTOS)\b/.test(norm)) || /^IMPUGNACAO$/.test(norm)) {
            return res('Impugnação à Contestação', 2, 'Parte Autora', false, 'impugnacao_contestacao', 'Parte Autora');
        }

        // 6. Contraminuta ao Agravo (Fase 2 no ED — antes de Contraminuta aos EDs e de Agravo)
        if (/\b(CONTRAMINUTA|CONTRA[\s-]*MINUTA)\b/.test(norm) && /\bAGRAVO\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExec = p && (p.chave === 'exequente' || p.chave === 'executada') ? p.poloPopup : null;
            return res('Contraminuta (ao Agravo)', 2, poloExec, !poloExec, slugCustom, 'Comum', textoOriginal);
        }

        // 7. Contraminuta aos EDs (Fase 1 no ED — antes de Embargos de Declaração)
        if (/\b(CONTRAMINUTA|CONTRA[\s-]*MINUTA)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExt = p && ['autora', 're', 're2'].includes(p.chave) ? p.poloExtrator : null;
            return res('Contraminuta aos EDs', 1, p?.poloPopup || null, !p?.poloPopup, 'contraminuta', poloExt, null, poloExt ? null : 'contraminuta_polo');
        }

        // 8. Decisões Judiciais (Fase 3 — antes de Embargos para blindar "Sentença/Decisão de Embargos")
        if (!REGEX_NAO_DECISAO_JUDICIAL.test(norm)) {
            if (/\bDECISAO\b.*\bEMBARGOS\s+A\s+EXECUCAO\b/.test(norm)) {
                return res('Decisão de Embargos à Execução', 3, 'Juízo', false, 'decisao', 'Comum');
            }
            if (/\bSENTENCA\b.*\bLIQUIDACAO\b/.test(norm)) {
                return res('Sentença de Liquidação', 3, 'Juízo', false, 'decisao', 'Comum');
            }
            if (/\b(SENTENCA|DECISAO)\b.*\bEMBARGOS\b/.test(norm)) {
                return res('Sentença de Embargos de Declaração', 3, 'Juízo', false, 'decisao', 'Comum');
            }
            if (/\bACORDAO\b/.test(norm)) {
                return res('Acórdão Embargado', 3, 'Juízo', false, 'decisao', 'Comum');
            }
            if (/\bSENTENCA\b.*\b(1[AO]?\s*GRAU|ORIGEM|PRIMEIRO\s+GRAU)\b/.test(norm)) {
                return res('Sentença de 1º Grau (Origem)', 3, 'Juízo', false, 'sentenca_primeiro_grau', 'Comum');
            }
            if (/\bSENTENCA\b/.test(norm)) {
                return res('Sentença Embargada', 3, 'Juízo', false, 'decisao', 'Comum');
            }
        }

        // 9. Embargos à Execução (Fase 1 no ED — antes de Embargos de Declaração)
        if (/\bEMBARGOS\s+A\s+EXECUCAO\b/.test(norm)) {
            return res('Embargos à Execução', 1, 'Parte Executada', false, slugCustom, 'Comum', textoOriginal);
        }

        // 10. Embargos de Declaração / EDs (Fase 1 no ED — neutraliza rebaixamento sobre Tier 4; exclui atos procedimentais)
        if (!REGEX_ATO_PARTE_SOBRE_LAUDO.test(norm)
            && !/\b(IMPUGNACAO|CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO|PUBLICACAO|EXPEDIENTE|COMPROVANTE|GUIA|DEPOSITO|EDITAL)\b/.test(norm)
            && /\b(EMBARGOS(\s+(DE\s+DECLARACAO|DECLARATORIOS?))?|EDS?)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExt = p && ['autora', 're', 're2'].includes(p.chave) ? p.poloExtrator : null;
            return res('Embargos de Declaração', 1, p?.poloPopup || null, !p?.poloPopup, 'embargos', poloExt, null, poloExt ? null : 'embargos_polo');
        }

        // 11. Audiência de Instrução (Fase 2 no ED — antes de Ata de Audiência genérica)
        if (/\b(AUDIENCIA|ATA)\b.*\bINSTRUCAO\b|\bINSTRUCAO\b.*\bAUDIENCIA\b/.test(norm)) {
            return res('Audiência de Instrução', 2, null, true, 'audiencia_instrucao', 'Comum');
        }

        // 12. Ata de Audiência (Fase 4 — antes de Petição Inicial para blindar "Ata de Audiência Inicial")
        if (/\bATA\b.*\bAUDIENCIA\b|\bAUDIENCIA\b.*\bATA\b|\bTERMO\s+DE\s+AUDIENCIA\b|\bATA\s+(UNA|INICIAL)\b/.test(norm)) {
            return res('Ata de Audiência', 4, null, true, 'ata_audiencia', 'Comum');
        }

        // 13. Petição Inicial (Fase 2 — no ED o docTipo é 'peticao_inicial')
        if (/\b(PETICAO\s+INICIAL|EXORDIAL|PECA\s+DE\s+INGRESSO|INICIAL)\b/.test(norm) && !/\bAUDIENCIA\b/.test(norm)) {
            return res('Petição Inicial', 2, 'Parte Autora', false, 'peticao_inicial', 'Parte Autora');
        }

        // 13.5. Razões Finais / Alegações Finais / Memoriais (Fase 2 no ED)
        if (/\b(RAZOES\s+FINAIS|ALEGACOES\s+FINAIS|MEMORIAIS)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const isPoloValido = Boolean(p && ['autora', 're', 're2'].includes(p.chave));
            const poloPop = isPoloValido ? p.poloPopup : null;
            const poloExt = isPoloValido ? p.poloExtrator : null;
            return res('Razões Finais', 2, poloPop, !poloPop, 'razoes_finais', poloExt, null, poloExt ? null : 'razoes_finais_polo');
        }

        // 14. Contrarrazões ao RO (Fase 2 no ED)
        if (/\bCONTRARRAZOES\b|\bCONTRA[\s-]*RAZOES\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExt = p && ['autora', 're', 're2'].includes(p.chave) ? p.poloExtrator : null;
            return res('Contrarrazões ao RO', 2, p?.poloPopup || null, !p?.poloPopup, 'contrarrazoes', poloExt, null, poloExt ? null : 'contrarrazoes_polo');
        }

        // 15. Agravo de Petição / Agravo (Fase 2 no ED — exclui Instrumento, Regimental, Interno e Retido)
        if (/\bAGRAVO\b/.test(norm) && !REGEX_AGRAVO_NAO_PETICAO.test(norm)) {
            const p = _detectarPoloLivre(norm);
            let polo = null, exigirTerc = false;
            if (p && (p.chave === 'exequente' || p.chave === 'autora')) polo = 'Parte Exequente';
            else if (p && (p.chave === 'executada' || p.chave === 're' || p.chave === 're2')) polo = 'Parte Executada';
            else if (p && p.chave === 'terceiro') exigirTerc = true;
            return res('Agravo de Petição', 2, polo, !polo, slugCustom, 'Comum', textoOriginal, null, null, exigirTerc);
        }

        // 16. Recurso Ordinário (Fase 2 no ED)
        if (/\b(RECURSO\s+ORDINARIO|RO)\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExt = p && ['autora', 're', 're2'].includes(p.chave) ? p.poloExtrator : null;
            return res('Recurso Ordinário', 2, p?.poloPopup || null, !p?.poloPopup, 'recurso_ordinario', poloExt, null, poloExt ? null : 'recurso_polo');
        }

        // 17. Contestação (Fase 2 no ED)
        if (/\bCONTESTACAO\b/.test(norm)) {
            const p = _detectarPoloLivre(norm);
            const poloExt = p?.chave === 're2'
                ? 'Parte Ré 2'
                : (/\b(1A?\s*RE|RE\s*1|PRIMEIRA\s*RE)\b/.test(norm) ? 'Parte Ré' : null);
            return res('Contestação', 2, 'Parte Ré', false, 'contestacao', poloExt, null, poloExt ? null : 'contestacao_polo');
        }

        // 18. Laudo Complementar (antes de Laudo Pericial; exclui manifestações/ciência de parte)
        if (!REGEX_ATO_PARTE_SOBRE_LAUDO.test(norm)
            && ((/\bLAUDO\b/.test(norm) && /\b(COMPLEMENTAR|ESCLARECIMENT|ADITIVO|RETIFICADOR)\b/.test(norm))
                || /\bESCLARECIMENTOS\s+(DO\s+)?PERIT/.test(norm))) {
            return res('Laudo Complementar', 4, 'Perito', false, slugCustom, 'Comum', textoOriginal);
        }

        // 19. Laudo Pericial (exclui manifestações/ciência/quesitos/honorários)
        if (!REGEX_ATO_PARTE_SOBRE_LAUDO.test(norm) && /\b(LAUDO|PERICIA)\b/.test(norm)) {
            return res('Laudo Pericial', 4, 'Perito', false, 'laudo_pericial', 'Comum');
        }

        // 20. Atos da Secretaria / Certidões (nativo de DOC_NOMES no ED)
        if (/\b(CERTIDAO|ATOS?\s+DA\s+SECRETARIA)\b/.test(norm)) {
            return res('Atos da Secretaria / Certidões', 4, 'Auxiliar da Justiça', false, 'atos_secretaria', 'Comum');
        }

        // 20.1. Despacho de Intimação (Contraditório nos Embargos)
        if (/\bDESPACHO\b/.test(norm) && /\b(INTIMACAO|CONTRADITORIO|MANIFESTACAO|EFEITO\s+MODIFICATIVO|CONTRAMINUTA)\b/.test(norm)) {
            return res('Decisão / Despacho (Andamento)', 4, 'Juízo', false, 'despacho_intimacao', 'Comum');
        }

        // 21. Documentos Frequentes (Fase 4 — neutros com sugestão destacada em "Sem indicar parte")
        if (/\b(CCT|ACT|CONVENCAO\s+COLETIVA|ACORDO\s+COLETIVO|NORMA\s+COLETIVA)\b/.test(norm)) {
            return res('CCT/ACT', 4, '', false, slugCustom, 'Comum', textoOriginal);
        }
        if (/\b(TRCT|TERMO\s+DE\s+RESCISAO|RESCISAO\s+CONTRATUAL)\b/.test(norm)) {
            return res('TRCT', 4, '', false, slugCustom, 'Comum', textoOriginal);
        }
        if (/\b(CTPS|CARTEIRA\s+DE\s+TRABALHO)\b/.test(norm)) {
            return res('CTPS', 4, '', false, slugCustom, 'Comum', textoOriginal);
        }
        if (/\b(HOLERITES?|CONTRACHEQUES?|CONTRA[\s-]*CHEQUES?|RECIBOS?\s+DE\s+PAGAMENTO|RECIBOS?\s+SALARIA|FICHAS?\s+FINANCEIRA)\b/.test(norm)) {
            return res('Holerite', 4, '', false, slugCustom, 'Comum', textoOriginal);
        }

        // 22. Manifestações e atos de parte genéricos (ex.: "Manifestação sobre o Laudo", "Ciência do Laudo")
        if (REGEX_ATO_PARTE_SOBRE_LAUDO.test(norm)) {
            return res('Documento / Manifestação', 4, null, false, slugCustom, 'Comum', textoOriginal, null, textoOriginal);
        }

        // 23. Fallback para nomes livres (ex.: "Cartões de Ponto", "PPP", "Agravo de Instrumento")
        return res('Documento (Prova Pré-constituída)', 4, null, false, slugCustom, 'Comum', textoOriginal, null, textoOriginal);
    }

    const REGEX_SUMARIO_TIPO_BLOQUEADO = /\b(CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO|COMPROVANTE|GUIA|CUSTAS|DEPOSITO|OFICIO|MANDADO|ALVARA|EXPEDIENTE|TERMO|ATO ORDINATORIO|PUBLICACAO|EDITAL|ANEXO)\b/;
    const REGEX_SUMARIO_PREFIXO_BLOQUEADO = /^(CERTIDAO|INTIMACAO|NOTIFICACAO|COMPROVANTE|GUIA|DESPACHO|OFICIO|MANDADO|ALVARA|EXPEDIENTE|TERMO(?!\s+DE\s+(?:RESCISAO|AUDIENCIA))|PROTOCOLO|CUSTAS|DEPOSITO|ATO ORDINATORIO|PUBLICACAO|EDITAL|DISTRIBUICAO|AUTUACAO|JUNTADA|VISTA|REMESSA|DEVOLUCAO|CONCLUSAO|CAPA DO PROCESSO|SUMARIO PJE|DOCUMENTO DIVERSO|OUTROS? DOCUMENTOS?|PETICAO(?!\s+INICIAL)(\s*\(OUTRAS\))?|MANIFESTACAO|ANEXO)\b/;
    const REGEX_TERMO_ACESSORIO_ENGLOBANTE = /\b(COMPROVANTE|GUIA|CUSTAS|DEPOSITO|ADMISSIBILIDADE|PUBLICACAO|CERTIDAO|INTIMACAO|NOTIFICACAO|DESPACHO|EDITAL)\b/;

    // Allowlist alinhada estritamente aos rótulos nativos do módulo ED (Fases 1 a 4);
    // mantém Certidões, Despachos e o fallback genérico "Documento (Prova Pré-constituída)" bloqueados no sumário.
    const DOC_LABELS_SUMARIO_CONFIAVEIS = new Set([
        'Embargos de Declaração',
        'Contraminuta aos EDs',
        'Embargos à Execução',
        'Impugnação aos Cálculos',
        'Recurso Ordinário',
        'Contrarrazões ao RO',
        'Petição Inicial',
        'Contestação',
        'Impugnação à Contestação',
        'Reconvenção',
        'Defesa à Reconvenção',
        'Razões Finais',
        'Audiência de Instrução',
        'Agravo de Petição',
        'Contraminuta (ao Agravo)',
        'Acórdão Embargado',
        'Sentença Embargada',
        'Sentença de Embargos de Declaração',
        'Sentença de Liquidação',
        'Decisão de Embargos à Execução',
        'Sentença de 1º Grau (Origem)',
        'Ata de Audiência',
        'Laudo Pericial',
        'Laudo Complementar',
        'Impugnação ao Laudo Pericial',
        'CCT/ACT',
        'TRCT',
        'CTPS',
        'Holerite'
    ]);

    /**
     * Classifica um título extraído do Sumário PJe para uso em sugestões automáticas (ED).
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

        if (!DOC_LABELS_SUMARIO_CONFIAVEIS.has(cl.docLabel)) {
            return null;
        }
        return cl;
    }

    // Catálogo Declarativo de Peças Auto-Favoritáveis via Alfinete (ED — SSOT extensível)
    const FAVORITOS_AUTO_CONFIG = Object.freeze([
        Object.freeze({ docTipo: 'peticao_inicial',        rotuloPadrao: 'Petição Inicial',          incluirPoloNoRotulo: false, ativo: true }),
        Object.freeze({ docTipo: 'impugnacao_contestacao', rotuloPadrao: 'Impugnação à Contestação', incluirPoloNoRotulo: false, ativo: true }),
        Object.freeze({ docTipo: 'laudo_pericial',         rotuloPadrao: 'Laudo Pericial',           incluirPoloNoRotulo: false, ativo: true }),
        Object.freeze({ docTipo: 'razoes_finais',          rotuloPadrao: 'Razões Finais',            incluirPoloNoRotulo: true,  ativo: true })
        // Expansão futura: bastará incluir novos descritores (ex.: CCT/ACT, Holerite) com `ativo: true`
    ]);

    const MAPA_FAVORITOS_AUTO = new Map(FAVORITOS_AUTO_CONFIG.map(cfg => [cfg.docTipo, cfg]));

    function obterRegrasFavoritosAuto() {
        return FAVORITOS_AUTO_CONFIG.filter(cfg => cfg.ativo);
    }

    /**
     * Resolve se um docTipo ou chave composta (`docTipo|polo`, incluindo `custom_*` compatível)
     * pertence às peças configuradas para inclusão automática na lista de Favoritos via Alfinete.
     */
    function obterRegraFavoritoAuto(chaveOuDocTipo, docLabel = null) {
        if (!chaveOuDocTipo) return null;
        const { docTipo } = parseChaveComposta(chaveOuDocTipo);
        if (!docTipo) return null;

        const direta = MAPA_FAVORITOS_AUTO.get(docTipo);
        if (direta && direta.ativo) return direta;

        // Compatibilidade com peças custom_* de backups anteriores (ex.: custom_razoes_finais|Parte Autora)
        if (docTipo.startsWith('custom_')) {
            const cl = classificarNomeLivre(resolverNome(docTipo, docLabel));
            if (cl && cl.extratorDocTipo) {
                const viaLivre = MAPA_FAVORITOS_AUTO.get(cl.extratorDocTipo);
                if (viaLivre && viaLivre.ativo) return viaLivre;
            }
        }
        return null;
    }

    function ehElegivelFavoritoAuto(chaveOuDocTipo, docLabel = null) {
        return Boolean(obterRegraFavoritoAuto(chaveOuDocTipo, docLabel));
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
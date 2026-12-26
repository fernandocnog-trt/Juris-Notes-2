/* ================================================
   ed_pje-parser.js — v5.1.0
   Módulo de Inteligência para Leitura do Sumário PJe
   Arquitetura Refatorada: Resiliência Vetorial e Heurística Reversa
   ================================================ */
window.PjeParser = (function () {
    'use strict';

    // Utilitário de sanitização de strings (Remove acentos e padroniza)
    const normalizeString = (str) => {
        if (!str) return '';
        return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
    };

    const PARSER_VERSION = 7;
    // Exclusões seguras para coluna "Tipo" (exige fronteiras de palavra; bloqueia termos liberados no ED)
    const REGEX_FALSO_POSITIVO_INICIAL_TIPO =
        /\b(AUDIENCIA|ATA|DESPACHO|DECISAO|SENTENCA|ACORDAO|CERTIDAO|INTIMACAO|EXPEDIENTE|OFICIO|ALVARA|MANDADO|COMPROVANTE|ANEXO|GUIA|CUSTAS|DEPOSITO|CONTESTACAO|IMPUGNACAO|EMENDA|ADITAMENTO|RECURSO|CONTRARRAZO\w*|CONTRAMINUTA|EMBARGOS|MANIFESTACAO|REPLICA)\b/;
    // Exclusões para texto livre da coluna "Documento": NÃO bloqueia "ANEXO", "COMPROVANTE" nem "DOCUMENTO"
    // (preserva "Petição Inicial com documentos anexos"), mas bloqueia "MANIFESTACAO"/"CONTRAMINUTA"/"EMBARGOS".
    const REGEX_FALSO_POSITIVO_INICIAL_DOC =
        /\b(AUDIENCIA|ATA|DESPACHO|DECISAO|SENTENCA|ACORDAO|CERTIDAO|INTIMACAO|EXPEDIENTE|OFICIO|ALVARA|MANDADO|CONTESTACAO|IMPUGNACAO|EMENDA|ADITAMENTO|RECURSO|CONTRARRAZO\w*|CONTRAMINUTA|EMBARGOS|MANIFESTACAO|REPLICA)\b/;
    const BATCH_RESOLUCAO_DESTINOS = 12;
    const MAX_BUSCA_CAUDA_SUMARIO = 5;
    const MAX_PAGINAS_SUMARIO = 150;
    const MAX_LOOKAHEAD_PROXIMO_DOC = 8;
    const MARGEM_X_COLUNA_TIPO = 18;
    const MIN_VAO_COLUNA = 6; // espaço entre palavras ≈ 2–3pt; vão entre colunas costuma ser >= 6pt
    const MAX_DISTANCIA_Y_MESMA_ENTRADA = 18;

    const REGEX_DATA_SUMARIO = /\b\d{2}\/\d{2}\/\d{4}\b/;
    const REGEX_DATA_HORA_SUMARIO = /\b\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}\b/;

    function gerarChaveDestino(dest) {
        if (!dest) return null;
        if (typeof dest === 'string') return `str:${dest}`;
        if (Array.isArray(dest) && dest.length > 0) {
            const ref = dest[0];
            if (typeof ref === 'object' && ref !== null && 'num' in ref) {
                return `ref:${ref.num}_${ref.gen ?? 0}`;
            }
            if (Number.isInteger(ref)) {
                return `idx:${ref}`;
            }
        }
        return null;
    }

    function linhaTemAssinaturaData(dadosLinha, xDocumento) {
        if (!dadosLinha || !Array.isArray(dadosLinha.itens)) return false;
        if (typeof xDocumento === 'number') {
            const textoEsquerda = normalizeString(
                dadosLinha.itens
                    .filter(it => it.x < xDocumento - 4)
                    .map(it => it.str)
                    .join(' ')
            );
            return REGEX_DATA_SUMARIO.test(textoEsquerda);
        }
        return REGEX_DATA_HORA_SUMARIO.test(normalizeString(dadosLinha.texto));
    }
    // Mantém exclusões auxiliares; libera CONTRAMINUTA, CONTRARRAZO e DESPACHO para coleções isoladas do ED
    const REGEX_TIPO_EXCLUIDO = /(DOCUMENTO DIVERSO|COMPROVANTE|ANEXO|CERTIDAO|INTIMACAO|TERMO|EXPEDIENTE|OFICIO|ALVARA|MANDADO|GUIA|CUSTAS|DEPOSITO)/;
    const REGEX_FALSO_POSITIVO_CONTRAMINUTA = /(DESPACHO|DECISAO|SENTENCA|ACORDAO|CERTIDAO|INTIMACAO|EXPEDIENTE|OFICIO|ALVARA|MANDADO|TERMO|GUIA|CUSTAS|COMPROVANTE|ANEXO|DEPOSITO|DOCUMENTO DIVERSO)/;
    const REGEX_FALSO_POSITIVO_CONTRARRAZOES = /(DESPACHO|DECISAO|SENTENCA|ACORDAO|CERTIDAO|INTIMACAO|EXPEDIENTE|OFICIO|ALVARA|MANDADO|TERMO|GUIA|CUSTAS|COMPROVANTE|ANEXO|DEPOSITO|DOCUMENTO DIVERSO)/;
    const REGEX_FALSO_POSITIVO_DESPACHO = /(DECISAO|SENTENCA|ACORDAO|CERTIDAO|INTIMACAO|EXPEDIENTE|OFICIO|ALVARA|MANDADO|TERMO|GUIA|CUSTAS|COMPROVANTE|ANEXO|DEPOSITO|DOCUMENTO DIVERSO)/;
    const REGEX_MANIFESTACAO_ED = /(MANIFESTACAO|RESPOSTA)\s+(AOS?|SOBRE|EM\s+FACE\s+DOS?)\s+(OS\s+)?EMBARGOS/;
    const REGEX_TOKEN_ID_PJE = /^[a-f0-9]{7,8}$/i;
    const REGEX_ID_AO_LADO_DATA = /\b([a-f0-9]{7,8})\s+\d{2}\/\d{2}\/\d{4}\b|\b\d{2}\/\d{2}\/\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?\s+([a-f0-9]{7,8})\b/i;
    const REGEX_TIPO_GENERICO = /^(PETICAO(\s*\(OUTRAS\))?|OUTROS DOCUMENTOS?|MANIFESTACAO)$/;
    const REGEX_EMBARGOS_DECLARACAO = /EMBARGOS\s+(DE\s+DECLARACAO|DECLARATORIO)/;
    const REGEX_FALSO_POSITIVO_EMBARGOS = /(CONTRAMINUTA|CONTRARRAZO|RESPOSTA|IMPUGNACAO|MANIFESTACAO\s+(SOBRE|AOS|EM\s+FACE|ACERCA|CONTRA)|DESPACHO|DECISAO|SENTENCA|ACORDAO|CERTIDAO|INTIMACAO|TERMO|GUIA|CUSTAS|COMPROVANTE|ANEXO|DEPOSITO|DOCUMENTO DIVERSO)/;
    const REGEX_FALSO_POSITIVO_CONTESTACAO = /(IMPUGNACAO|MANIFESTACAO|REPLICA|DOCUMENTO DIVERSO)/;
    const REGEX_FALSO_POSITIVO_RECURSO = /(CONTRARRAZO|CONTRAMINUTA|DESPACHO|DECISAO|CERTIDAO|INTIMACAO|TERMO|GUIA|CUSTAS|COMPROVANTE|ANEXO|DEPOSITO|DOCUMENTO DIVERSO)/;
    const REGEX_FALSO_POSITIVO_SENTENCA = /(RECURSO|CONTRARRAZO|CONTRAMINUTA|INTIMACAO|CERTIDAO|DESPACHO|EXPEDIENTE|IMPUGNACAO|MANIFESTACAO|PETICAO|TERMO|OFICIO|ALVARA|MANDADO|DOCUMENTO DIVERSO)/;
    const REGEX_PREFIXO_ID_DATA_INICIO = /^(?:[a-f0-9]{7,8}\s+)?(?:\d{2}\/\d{2}\/\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?\s+)?(?:[a-f0-9]{7,8}\s+)?/i;
    const REGEX_TOKEN_DATA_HORA_SOLTO = /\b\d{2}\/\d{2}\/\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?\b/g;
    const REGEX_TIPO_GENERICO_TITULO = /^(DOCUMENTO DIVERSO|OUTROS? DOCUMENTOS?|PETICAO(\s*\(OUTRAS\))?|MANIFESTACAO|ANEXO)$/;
    const REGEX_ATO_PROCEDIMENTAL = /^(CERTIDAO|INTIMACAO|NOTIFICACAO|EXPEDIENTE|DOCUMENTO DIVERSO|OUTROS? DOCUMENTOS?|COMPROVANTE|ANEXO|TERMO|GUIA|CUSTAS|DEPOSITO)$/;
    const SIGLAS_JURIDICAS = new Set([
        'PJE', 'CTPS', 'TRCT', 'FGTS', 'INSS', 'CCT', 'ACT', 'EPI', 'CAT', 'PPP',
        'CLT', 'CPC', 'TRT', 'TST', 'STF', 'STJ', 'CPF', 'CNPJ', 'RO', 'AP', 'ED',
        'AI', 'RR', 'ID', 'RG', 'CNJ', 'OAB', 'MPT', 'RAIS', 'CAGED', 'PPRA',
        'PCMSO', 'LTCAT', 'ASO', 'IRRF', 'GFIP', 'SEFIP', 'GPS', 'DARF', 'GRU'
    ]);
    const PREPOSICOES_TITULO = new Set([
        'de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'as', 'os',
        'ao', 'aos', 'à', 'às', 'em', 'no', 'na', 'nos', 'nas',
        'para', 'por', 'com', 'sem', 'sobre', 'sob'
    ]);

    function _limparDescricaoColunaEsquerda(textoEsquerdaBruto, idPje = null) {
        let limpo = String(textoEsquerdaBruto || '')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(REGEX_PREFIXO_ID_DATA_INICIO, '')
            .replace(REGEX_TOKEN_DATA_HORA_SOLTO, ' ');

        if (idPje) {
            const esc = idPje.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            limpo = limpo.replace(new RegExp(`\\b${esc}\\b`, 'gi'), ' ');
        }

        return limpo.replace(/\s+/g, ' ').replace(/^[-–—:.\s]+|[-–—:\s]+$/g, '').trim();
    }

    function _formatarTituloSumario(textoBruto) {
        const limpo = String(textoBruto || '')
            .replace(/\s+/g, ' ')
            .replace(/^[-–—:.\s]+|[-–—:\s]+$/g, '')
            .trim();
        if (!limpo) return '';

        const temMinuscula = /[a-zà-öø-ÿ]/.test(limpo);
        let formatado = limpo;

        if (!temMinuscula) {
            formatado = limpo.split(' ').map((palavra, idx) => {
                const limpaSemPontuacao = palavra.replace(/[^A-ZÀ-ÖØ-Þ0-9]/gi, '').toUpperCase();
                if (SIGLAS_JURIDICAS.has(limpaSemPontuacao)) {
                    return limpaSemPontuacao === 'PJE' ? palavra.replace(/PJE/i, 'PJe') : palavra.toUpperCase();
                }
                const lower = palavra.toLowerCase();
                if (idx > 0 && PREPOSICOES_TITULO.has(lower)) return lower;
                return lower.charAt(0).toUpperCase() + lower.slice(1);
            }).join(' ');
        }

        return formatado.length > 60 ? formatado.slice(0, 59).trimEnd() + '…' : formatado;
    }

    function _escolherTituloLegivelEntrada(colunas) {
        const tipoOrig = _formatarTituloSumario(colunas.textoTipoOriginal);
        const docOrig = _formatarTituloSumario(colunas.textoDocLimpoOriginal);
        const tipoNorm = colunas.textoTipo || '';
        const docNorm = normalizeString(docOrig);

        // Prioriza a descrição quando o "Tipo" for genérico (ex.: "Documento Diverso" -> "Cartões de Ponto")
        const tipoEhGenerico = !tipoNorm || REGEX_TIPO_GENERICO_TITULO.test(tipoNorm);
        if (tipoEhGenerico && docOrig.length >= 3 && !REGEX_TIPO_GENERICO_TITULO.test(docNorm)) {
            return {
                titulo: docOrig,
                tipoNorm,
                prioritario: !REGEX_ATO_PROCEDIMENTAL.test(docNorm) && !REGEX_ATO_PROCEDIMENTAL.test(tipoNorm)
            };
        }

        if (tipoOrig) {
            return {
                titulo: tipoOrig,
                tipoNorm,
                prioritario: !REGEX_ATO_PROCEDIMENTAL.test(tipoNorm)
            };
        }

        if (docOrig.length >= 3) {
            return {
                titulo: docOrig,
                tipoNorm,
                prioritario: !REGEX_ATO_PROCEDIMENTAL.test(docNorm)
            };
        }

        return { titulo: '', tipoNorm, prioritario: false };
    }

    // Cede controle à thread principal entre páginas para manter a UI fluida
    const cederThreadPrincipal = () =>
        (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function')
            ? scheduler.yield()
            : new Promise(resolve => setTimeout(resolve, 0));

    async function aguardarWorkerLivre(maxEsperaMs = 420) {
        const inicio = performance.now();
        while (
            window.PdfEngine &&
            typeof window.PdfEngine.isRenderizacaoPrioritariaAtiva === 'function' &&
            window.PdfEngine.isRenderizacaoPrioritariaAtiva() &&
            (performance.now() - inicio) < maxEsperaMs
        ) {
            await new Promise(resolve => setTimeout(resolve, 60));
        }
        await cederThreadPrincipal();
    }

    // =========================================================================
    // CAMADA PURA 1: Detecção geométrica de colunas e classificação híbrida (ED)
    // =========================================================================
    function detectarColunasNaPagina(linhasOrdenadas) {
        for (let i = 0; i < linhasOrdenadas.length; i++) {
            const linha = linhasOrdenadas[i];
            const textoNorm = normalizeString(linha.texto);
            // Linhas de dados contêm data DD/MM/AAAA e nunca são cabeçalho de tabela
            if (REGEX_DATA_SUMARIO.test(textoNorm)) continue;
            if (!textoNorm.includes('TIPO')) continue;
            if (!textoNorm.includes('DOCUMENTO') && !textoNorm.includes('DATA') && !textoNorm.includes('ID')) continue;

            let xTipo = null;
            let xDocumento = null;
            let xId = null;
            for (let j = 0; j < linha.itens.length; j++) {
                const it = linha.itens[j];
                const strNorm = normalizeString(it.str);
                if (xTipo === null && (strNorm === 'TIPO' || strNorm.startsWith('TIPO'))) {
                    xTipo = it.x;
                }
                if (xDocumento === null && strNorm.includes('DOCUMENTO')) {
                    xDocumento = it.x;
                }
                if (xId === null && (strNorm === 'ID' || strNorm === 'ID.' || strNorm.startsWith('ID.'))) {
                    xId = it.x;
                }
            }
            if (xTipo !== null) {
                if (xDocumento !== null && xTipo <= xDocumento) return null; // rejeita layout invertido
                return { xTipo, xDocumento, xId };
            }
        }
        return null;
    }

    function _extrairIdPjeDaEntrada(linhas, textoCompleto, xId = null) {
        const primeiraLinha = linhas[0] || [];

        // 1. Posição geométrica da coluna "Id." quando detectada no cabeçalho
        if (typeof xId === 'number' && primeiraLinha.length > 0) {
            const candidatoColuna = primeiraLinha.find(it => {
                const tok = String(it.str || '').trim();
                return Math.abs(it.x - xId) <= 36 && REGEX_TOKEN_ID_PJE.test(tok);
            });
            if (candidatoColuna) return candidatoColuna.str.trim().toLowerCase();
        }

        // 2. Fallback tolerante à ordem das colunas (ID antes OU depois da data DD/MM/AAAA)
        const textoLinha0 = primeiraLinha.map(i => i.str).join(' ');
        const match = textoLinha0.match(REGEX_ID_AO_LADO_DATA) || textoCompleto.match(REGEX_ID_AO_LADO_DATA);
        const capturado = match ? (match[1] || match[2]) : null;
        return capturado ? capturado.toLowerCase() : null;
    }

    function extrairColunasDaEntrada(itens, xTipo, xDocumento = null, xId = null) {
        if (!Array.isArray(itens) || itens.length === 0) {
            return {
                textoTipo: '', textoDocumento: '', textoCompleto: '', idPje: null,
                textoTipoOriginal: '', textoDocLimpoOriginal: ''
            };
        }

        // Agrupa em linhas (tolerância de 2pt) usando apenas ordenações estritamente transitivas
        const porY = [...itens].sort((a, b) => (b.y ?? 0) - (a.y ?? 0));
        const linhasAgrupadas = [];
        porY.forEach(it => {
            const yAtual = it.y ?? 0;
            const ultima = linhasAgrupadas[linhasAgrupadas.length - 1];
            if (ultima && Math.abs(ultima.yRef - yAtual) <= 2) {
                ultima.itens.push(it);
            } else {
                linhasAgrupadas.push({ yRef: yAtual, itens: [it] });
            }
        });
        const linhas = linhasAgrupadas.map(l => l.itens.sort((a, b) => a.x - b.x));

        const textoCompletoBruto = linhas.flat().map(i => i.str).join(' ');
        const textoCompleto = normalizeString(textoCompletoBruto);
        const idPje = _extrairIdPjeDaEntrada(linhas, textoCompleto, xId);

        if (typeof xTipo !== 'number' || (typeof xDocumento === 'number' && xTipo <= xDocumento)) {
            return {
                textoTipo: '',
                textoDocumento: textoCompleto,
                textoCompleto,
                idPje,
                textoTipoOriginal: '',
                textoDocLimpoOriginal: _limparDescricaoColunaEsquerda(textoCompletoBruto, idPje)
            };
        }

        // Faixa horizontal plausível para a borda esquerda da coluna "Tipo":
        // piso bem à direita de xDocumento impede capturar o vão entre Data e Documento
        const piso = typeof xDocumento === 'number'
            ? xDocumento + Math.max(40, (xTipo - xDocumento) * 0.45)
            : xTipo * 0.55;
        const teto = xTipo + Math.max(MARGEM_X_COLUNA_TIPO, 24);

        // Fallback proporcional para cabeçalho "Tipo" centralizado, protegido pelo piso
        const margemFallback = typeof xDocumento === 'number'
            ? Math.min(46, Math.max(MARGEM_X_COLUNA_TIPO, Math.round((xTipo - xDocumento) * 0.14)))
            : Math.max(MARGEM_X_COLUNA_TIPO, 36);
        let corteEntrada = Math.max(piso, xTipo - margemFallback);
        let maiorVao = 0;

        // Projeção horizontal 1D de todos os itens da entrada (funciona mesmo quando
        // "Documento" e "Tipo" estão em linhas Y diferentes por quebra de célula)
        const intervalosX = itens
            .map(it => ({ start: it.x, end: it.x + Math.max(0, it.width || 0) }))
            .sort((a, b) => a.start - b.start);

        const clustersX = [];
        intervalosX.forEach(iv => {
            const ultimo = clustersX[clustersX.length - 1];
            if (ultimo && iv.start - ultimo.end < MIN_VAO_COLUNA) {
                ultimo.end = Math.max(ultimo.end, iv.end);
            } else {
                clustersX.push({ start: iv.start, end: iv.end });
            }
        });

        for (let i = 1; i < clustersX.length; i++) {
            const prev = clustersX[i - 1];
            const curr = clustersX[i];
            if (curr.start <= piso || curr.start > teto) continue;
            const vao = curr.start - prev.end;
            if (vao >= MIN_VAO_COLUNA && vao > maiorVao) {
                maiorVao = vao;
                // Recua para dentro do vão livre sem jamais invadir prev (absorve jitter em 2ª linha)
                corteEntrada = curr.start - Math.min(8, vao * 0.5);
            }
        }

        const partesDoc = [];
        const partesTipo = [];
        linhas.forEach(itensLinha => {
            itensLinha.forEach(it => (it.x >= corteEntrada ? partesTipo : partesDoc).push(it.str));
        });

        const textoTipoOriginal = partesTipo.join(' ').replace(/\s+/g, ' ').trim();
        const textoDocEsquerdaBruto = partesDoc.join(' ');
        const textoDocLimpoOriginal = _limparDescricaoColunaEsquerda(textoDocEsquerdaBruto, idPje);

        return {
            textoTipo: normalizeString(textoTipoOriginal),
            textoDocumento: normalizeString(textoDocEsquerdaBruto),
            textoCompleto,
            idPje,
            textoTipoOriginal,
            textoDocLimpoOriginal
        };
    }

    /**
     * Aceita tanto `{ itens }` (retrocompatível) quanto `colunasPreExtraidas`
     * para evitar duplicar `extrairColunasDaEntrada` durante `analisarSumario`.
     */
    function classificarEntradaSumario(entrada, xTipo, xDocumento = null, colunasPreExtraidas = null) {
        const { textoTipo, textoDocumento, textoCompleto } = colunasPreExtraidas
            || extrairColunasDaEntrada(entrada.itens, xTipo, xDocumento);
        if (!textoCompleto) return null;

        const ehContraminuta = (txt) => /(CONTRAMINUTA|CONTRA[\s-]*MINUTA)/.test(txt) && !REGEX_FALSO_POSITIVO_CONTRAMINUTA.test(txt);
        const ehContrarrazoes = (txt) => /(CONTRARRAZO|CONTRA[\s-]*RAZO)/.test(txt) && !REGEX_FALSO_POSITIVO_CONTRARRAZOES.test(txt);
        const ehPeticaoInicialTipo = (txt) =>
            (/^(?:PETICAO\s+INICIAL\b|INICIAL$)/.test(txt)) && !REGEX_FALSO_POSITIVO_INICIAL_TIPO.test(txt);
        const ehPeticaoInicialDoc = (txt) =>
            (/\bPETICAO\s+INICIAL\b/.test(txt)) && !REGEX_FALSO_POSITIVO_INICIAL_DOC.test(txt);

        // Modo primário: coluna "Tipo" localizada geometricamente
        if (typeof xTipo === 'number' && textoTipo) {
            if (REGEX_TIPO_EXCLUIDO.test(textoTipo)) {
                return null;
            }
            if (ehPeticaoInicialTipo(textoTipo)) {
                return { categoria: 'peticao_inicial', subtipo: 'peticao_inicial' };
            }
            if (REGEX_EMBARGOS_DECLARACAO.test(textoTipo) && !REGEX_FALSO_POSITIVO_EMBARGOS.test(textoTipo)) {
                return { categoria: 'embargos_declaracao', subtipo: 'embargos_declaracao' };
            }
            // Proteção secundária se "Embargos" e "de Declaração" ficarem divididos na fronteira de coluna
            if (
                (
                    (textoDocumento.endsWith('EMBARGOS') && /^((DE\s+)?DECLARACAO|DECLARATORIO)/.test(textoTipo)) ||
                    (textoDocumento.endsWith('EMBARGOS DE') && /^DECLARACAO/.test(textoTipo))
                ) &&
                !REGEX_FALSO_POSITIVO_EMBARGOS.test(textoCompleto)
            ) {
                return { categoria: 'embargos_declaracao', subtipo: 'embargos_declaracao' };
            }
            if (ehContraminuta(textoTipo)) {
                return { categoria: 'contraminuta', subtipo: 'contraminuta' };
            }
            if (ehContrarrazoes(textoTipo)) {
                return { categoria: 'contrarrazoes', subtipo: 'contrarrazoes' };
            }
            if (textoTipo.includes('CONTESTACAO') && !REGEX_FALSO_POSITIVO_CONTESTACAO.test(textoTipo)) {
                return { categoria: 'contestacao', subtipo: 'contestacao' };
            }
            if (textoTipo.includes('RECURSO ORDINARIO') && !REGEX_FALSO_POSITIVO_RECURSO.test(textoTipo)) {
                return { categoria: 'recurso_ordinario', subtipo: 'recurso_ordinario' };
            }
            // Proteção secundária se "Recurso" e "Ordinário" ficarem divididos na fronteira de coluna
            if (
                textoDocumento.endsWith('RECURSO') &&
                textoTipo.startsWith('ORDINARIO') &&
                !REGEX_FALSO_POSITIVO_RECURSO.test(textoCompleto)
            ) {
                return { categoria: 'recurso_ordinario', subtipo: 'recurso_ordinario' };
            }
            if ((textoTipo.includes('SENTENCA') || textoTipo.includes('ACORDAO')) && !REGEX_FALSO_POSITIVO_SENTENCA.test(textoTipo)) {
                const subtipo = textoTipo.includes('ACORDAO')
                    ? 'acordao'
                    : (textoCompleto.includes('EMBARGO') ? 'embargos' : 'sentenca');
                return { categoria: 'decisao', subtipo };
            }
            if (/^DESPACHO\b/.test(textoTipo) && !REGEX_FALSO_POSITIVO_DESPACHO.test(textoTipo)) {
                return { categoria: 'despacho', subtipo: 'despacho' };
            }
            // Fallback controlado para peças protocoladas sob tipo genérico ("Petição" / "Manifestação")
            if (REGEX_TIPO_GENERICO.test(textoTipo)) {
                if (REGEX_EMBARGOS_DECLARACAO.test(textoDocumento) && !REGEX_FALSO_POSITIVO_EMBARGOS.test(textoDocumento)) {
                    return { categoria: 'embargos_declaracao', subtipo: 'embargos_declaracao' };
                }
                if (ehContraminuta(textoDocumento) || (REGEX_MANIFESTACAO_ED.test(textoDocumento) && !REGEX_FALSO_POSITIVO_CONTRAMINUTA.test(textoDocumento))) {
                    return { categoria: 'contraminuta', subtipo: 'contraminuta' };
                }
                if (ehContrarrazoes(textoDocumento)) {
                    return { categoria: 'contrarrazoes', subtipo: 'contrarrazoes' };
                }
                if (textoDocumento.includes('CONTESTACAO') && !REGEX_FALSO_POSITIVO_CONTESTACAO.test(textoDocumento)) {
                    return { categoria: 'contestacao', subtipo: 'contestacao' };
                }
                if (textoDocumento.includes('RECURSO ORDINARIO') && !REGEX_FALSO_POSITIVO_RECURSO.test(textoDocumento)) {
                    return { categoria: 'recurso_ordinario', subtipo: 'recurso_ordinario' };
                }
                if (ehPeticaoInicialDoc(textoDocumento)) {
                    return { categoria: 'peticao_inicial', subtipo: 'peticao_inicial' };
                }
            }
            return null;
        }

        // Fallback: PDF sem coluna "Tipo" detectável
        if (REGEX_EMBARGOS_DECLARACAO.test(textoCompleto) && !REGEX_FALSO_POSITIVO_EMBARGOS.test(textoCompleto)) {
            return { categoria: 'embargos_declaracao', subtipo: 'embargos_declaracao' };
        }
        if (ehContraminuta(textoCompleto)) {
            return { categoria: 'contraminuta', subtipo: 'contraminuta' };
        }
        if (ehContrarrazoes(textoCompleto)) {
            return { categoria: 'contrarrazoes', subtipo: 'contrarrazoes' };
        }
        if (textoCompleto.includes('CONTESTACAO') && !REGEX_FALSO_POSITIVO_CONTESTACAO.test(textoCompleto)) {
            return { categoria: 'contestacao', subtipo: 'contestacao' };
        }
        if (textoCompleto.includes('RECURSO ORDINARIO') && !REGEX_FALSO_POSITIVO_RECURSO.test(textoCompleto)) {
            return { categoria: 'recurso_ordinario', subtipo: 'recurso_ordinario' };
        }
        if ((textoCompleto.includes('SENTENCA') || textoCompleto.includes('ACORDAO')) && !REGEX_FALSO_POSITIVO_SENTENCA.test(textoCompleto)) {
            const subtipo = textoCompleto.includes('ACORDAO')
                ? 'acordao'
                : (textoCompleto.includes('EMBARGO') ? 'embargos' : 'sentenca');
            return { categoria: 'decisao', subtipo };
        }
        if (/\bDESPACHO\b/.test(textoCompleto) && !REGEX_FALSO_POSITIVO_DESPACHO.test(textoCompleto)) {
            return { categoria: 'despacho', subtipo: 'despacho' };
        }
        if (ehPeticaoInicialDoc(textoCompleto)) {
            return { categoria: 'peticao_inicial', subtipo: 'peticao_inicial' };
        }
        return null;
    }

    // =========================================================================
    // CAMADA 2: Resolução lazy de destinos PDF.js com cache
    // =========================================================================
    async function resolverPaginaDestino(pdfDoc, dest, destCache, inFlightCache = null) {
        if (!dest) return null;

        const cacheKey = gerarChaveDestino(dest);

        if (cacheKey && destCache.has(cacheKey)) {
            return destCache.get(cacheKey);
        }
        if (cacheKey && inFlightCache && inFlightCache.has(cacheKey)) {
            return inFlightCache.get(cacheKey);
        }

        const executar = (async () => {
            let numPaginaTarget = null;
            try {
                let destino = dest;
                if (typeof destino === 'string') {
                    destino = await pdfDoc.getDestination(destino);
                }

                if (Array.isArray(destino) && destino.length > 0) {
                    const pageRef = destino[0];
                    if (typeof pageRef === 'object' && pageRef !== null) {
                        const refKey = ('num' in pageRef) ? `ref:${pageRef.num}_${pageRef.gen ?? 0}` : null;
                        if (refKey && destCache.has(refKey)) {
                            numPaginaTarget = destCache.get(refKey);
                        } else {
                            const pageIndex = await pdfDoc.getPageIndex(pageRef);
                            if (Number.isInteger(pageIndex) && pageIndex >= 0) {
                                numPaginaTarget = pageIndex + 1;
                            }
                            if (refKey) destCache.set(refKey, numPaginaTarget);
                        }
                    } else if (Number.isInteger(pageRef) && pageRef >= 0) {
                        numPaginaTarget = pageRef + 1;
                    }
                }
            } catch (err) {
                numPaginaTarget = null;
            }

            if (cacheKey) {
                destCache.set(cacheKey, numPaginaTarget);
            }
            return numPaginaTarget;
        })();

        if (cacheKey && inFlightCache && !destCache.has(cacheKey)) {
            inFlightCache.set(cacheKey, executar);
            executar.finally(() => {
                if (inFlightCache.get(cacheKey) === executar) {
                    inFlightCache.delete(cacheKey);
                }
            });
        }
        return executar;
    }

    // =========================================================================
    // CAMADA 3: Coleta cooperativa contígua + Montagem de listas e intervalos
    // =========================================================================
    async function analisarSumario(pdfDoc) {
        const respostaVazia = (total = 0) => ({
            parserVersion: PARSER_VERSION,
            encontrado: false,
            modoColunaTipo: false,
            primeiraPaginaSumario: null,
            totalPaginasPdf: total,
            fronteirasSumario: [],
            atalhos: { acordao: null, sentenca: null, contestacao: null, contestacaoRe2: null },
            intervalos: { acordao: null, sentenca: null, contestacao: null, contestacaoRe2: null },
            decisoes: [],
            embargosDeclaracao: [],
            contestacoes: [],
            recursosOrdinarios: [],
            contraminutas: [],
            contrarrazoes: [],
            despachosPosDecisao: [],
            idsPorPaginaInicio: {},
            titulosPorPaginaInicio: {},
            tiposPorPaginaInicio: {},
            atosMultiplosPorPagina: {},
            paginasFimEstimado: [],
            peticaoInicial: null
        });

        if (!pdfDoc || !Number.isInteger(pdfDoc.numPages) || pdfDoc.numPages <= 0) {
            return respostaVazia(0);
        }

        const totalPaginasPdf = pdfDoc.numPages;
        const paginasSumario = [];
        let paginasIgnoradasNaCauda = 0;

        for (let i = totalPaginasPdf; i >= 1; i--) {
            if (paginasSumario.length === 0 && paginasIgnoradasNaCauda >= MAX_BUSCA_CAUDA_SUMARIO) break;
            if (paginasSumario.length >= MAX_PAGINAS_SUMARIO) break;

            let page = null;
            let encerrarVarredura = false;
            try {
                page = await pdfDoc.getPage(i);
                const textContent = await page.getTextContent();
                const fullTextNormal = normalizeString(textContent.items.map(t => t.str).join(' '));
                const annotations = await page.getAnnotations();
                const linkAnns = annotations.filter(a => a && a.subtype === 'Link' && a.dest && Array.isArray(a.rect));

                const temCabecalhoIndice =
                    fullTextNormal.includes('SUMARIO') ||
                    (fullTextNormal.includes('DOCUMENTO') && fullTextNormal.includes('TIPO'));
                const temPadraoLinha = REGEX_DATA_SUMARIO.test(fullTextNormal);

                const paginaQualificada = linkAnns.length > 0 && (
                    temCabecalhoIndice ||
                    (paginasSumario.length > 0 && temPadraoLinha) ||
                    (paginasSumario.length === 0 && linkAnns.length >= 2 && temPadraoLinha)
                );

                if (!paginaQualificada) {
                    if (paginasSumario.length > 0) encerrarVarredura = true;
                    else paginasIgnoradasNaCauda += 1;
                } else {
                    const linhasMap = new Map();
                    textContent.items.forEach(item => {
                        if (!item || !item.transform || !item.str || !item.str.trim()) return;
                        const x = Math.round(item.transform[4]);
                        const y = Math.round(item.transform[5]);
                        const height = Math.abs(item.transform[3]) || 0;
                        const width = typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : 0;

                        let dados = linhasMap.get(y);
                        if (!dados) {
                            dados = { y, texto: '', alturaReferencia: height, itens: [] };
                            linhasMap.set(y, dados);
                        }
                        dados.texto += item.str + ' ';
                        dados.itens.push({ str: item.str, x, y, width });
                        if (height > dados.alturaReferencia) dados.alturaReferencia = height;
                    });

                    const linhasOrdenadas = Array.from(linhasMap.values()).sort((a, b) => b.y - a.y);
                    const colunasPagina = detectarColunasNaPagina(linhasOrdenadas);

                    const usedLinks = new Map();
                    const entradasPagina = [];

                    linhasOrdenadas.forEach(dadosLinha => {
                        const textoLinha = normalizeString(dadosLinha.texto);
                        if (!textoLinha) return;

                        const ehCabecalhoTabela = /^SUMARIO\b/.test(textoLinha) ||
                            (textoLinha.includes('DOCUMENTO') && textoLinha.includes('TIPO'));
                        if (ehCabecalhoTabela) return;

                        const tolerancia = Math.max(dadosLinha.alturaReferencia || 0, 10) * 0.75;
                        const alturaEfetiva = Math.min(Math.max(dadosLinha.alturaReferencia || 0, 0), 20);
                        const centroTextoY = dadosLinha.y + alturaEfetiva * 0.5;
                        const xMinLinha = Math.min(...dadosLinha.itens.map(it => it.x));
                        const xMaxLinha = Math.max(...dadosLinha.itens.map(it => it.x + Math.max(0, it.width || 0)));

                        let linkMaisProximo = null;
                        let melhorTier = Infinity; // 1 = hit 2D direto; 2 = proximidade vertical
                        let menorDistancia = Infinity;

                        for (let j = 0; j < linkAnns.length; j++) {
                            const ann = linkAnns[j];
                            const [lx, ly, ux, uy] = ann.rect;
                            const minY = Math.min(ly, uy);
                            const maxY = Math.max(ly, uy);
                            if (centroTextoY < minY - tolerancia || centroTextoY > maxY + tolerancia) continue;

                            const minX = Math.min(lx, ux);
                            const maxX = Math.max(lx, ux);
                            const sobrepoeX = xMaxLinha >= minX - 2 && xMinLinha <= maxX + 2;
                            const dentroY = centroTextoY >= minY - 2 && centroTextoY <= maxY + 2;
                            const tier = (sobrepoeX && dentroY) ? 1 : 2;
                            const centroY = (minY + maxY) / 2;
                            const dist = Math.abs(centroTextoY - centroY);

                            if (tier < melhorTier || (tier === melhorTier && dist < menorDistancia)) {
                                melhorTier = tier;
                                menorDistancia = dist;
                                linkMaisProximo = ann;
                            }
                        }

                        if (!linkMaisProximo) return;

                        const xDocPagina = colunasPagina ? colunasPagina.xDocumento : null;
                        const linhaTemData = linhaTemAssinaturaData(dadosLinha, xDocPagina);
                        const chaveGrupo = gerarChaveDestino(linkMaisProximo.dest) || linkMaisProximo;
                        const entradaExistente = usedLinks.get(chaveGrupo);

                        if (entradaExistente) {
                            const distY = Math.abs(entradaExistente.ultimoY - dadosLinha.y);
                            const mesmoDocumento =
                                distY <= MAX_DISTANCIA_Y_MESMA_ENTRADA &&
                                !(entradaExistente.temData && linhaTemData);

                            if (mesmoDocumento) {
                                entradaExistente.itens.push(...dadosLinha.itens);
                                entradaExistente.ultimoY = dadosLinha.y;
                                if (linhaTemData) entradaExistente.temData = true;
                                return;
                            }
                        }

                        const entrada = {
                            itens: [...dadosLinha.itens],
                            dest: linkMaisProximo.dest,
                            ultimoY: dadosLinha.y,
                            temData: linhaTemData,
                            xTipoPagina: colunasPagina ? colunasPagina.xTipo : null,
                            xDocumentoPagina: xDocPagina,
                            xIdPagina: colunasPagina ? colunasPagina.xId : null
                        };
                        usedLinks.set(chaveGrupo, entrada);
                        entradasPagina.push(entrada);
                    });

                    if (entradasPagina.length === 0) {
                        if (paginasSumario.length > 0) encerrarVarredura = true;
                        else paginasIgnoradasNaCauda += 1;
                    } else {
                        paginasSumario.push({
                            pageNum: i,
                            entradas: entradasPagina,
                            xTipo: colunasPagina ? colunasPagina.xTipo : null,
                            xDocumento: colunasPagina ? colunasPagina.xDocumento : null,
                            xId: colunasPagina ? colunasPagina.xId : null
                        });
                        if (fullTextNormal.includes('SUMARIO')) {
                            encerrarVarredura = true;
                        }
                    }
                }
            } catch (err) {
                console.warn(`[PjeParser] Falha silenciosa na leitura da página ${i}:`, err);
            } finally {
                if (page && typeof page.cleanup === 'function') {
                    try {
                        page.cleanup();
                    } catch (_) {
                        // Ignora erro secundário de cleanup
                    }
                }
            }

            if (encerrarVarredura) break;
            await aguardarWorkerLivre();
        }

        if (paginasSumario.length === 0) {
            return respostaVazia(totalPaginasPdf);
        }

        // Ordem física crescente das páginas do sumário e propagação das coordenadas de cabeçalho
        paginasSumario.reverse();
        const primeiraPaginaSumario = paginasSumario[0].pageNum;
        const pagComCabecalho = paginasSumario.find(p => typeof p.xTipo === 'number') || null;
        const xTipoGlobal = pagComCabecalho ? pagComCabecalho.xTipo : null;
        const xDocumentoGlobal = pagComCabecalho ? pagComCabecalho.xDocumento : null;
        const xIdGlobal = pagComCabecalho ? pagComCabecalho.xId : null;

        const entradasCronologicas = [];
        paginasSumario.forEach(p => {
            p.entradas.forEach(e => {
                entradasCronologicas.push({
                    itens: e.itens,
                    dest: e.dest,
                    xTipo: typeof e.xTipoPagina === 'number' ? e.xTipoPagina : xTipoGlobal,
                    xDocumento: typeof e.xDocumentoPagina === 'number' ? e.xDocumentoPagina : xDocumentoGlobal,
                    xId: typeof e.xIdPagina === 'number' ? e.xIdPagina : xIdGlobal
                });
            });
        });

        const destCache = new Map();
        const inFlightCache = new Map();
        const paginasEntradas = new Array(entradasCronologicas.length).fill(null);

        // Resolução cooperativa em lotes com compartilhamento de Promises in-flight
        for (let base = 0; base < entradasCronologicas.length; base += BATCH_RESOLUCAO_DESTINOS) {
            const fimLote = Math.min(entradasCronologicas.length, base + BATCH_RESOLUCAO_DESTINOS);
            const promessas = [];
            for (let idx = base; idx < fimLote; idx++) {
                promessas.push(
                    resolverPaginaDestino(pdfDoc, entradasCronologicas[idx].dest, destCache, inFlightCache)
                        .then(pag => { paginasEntradas[idx] = pag; })
                );
            }
            await Promise.all(promessas);
            if (fimLote < entradasCronologicas.length) await aguardarWorkerLivre();
        }

        // Normaliza sumários em ordem decrescente usando primeira e última página válidas
        if (entradasCronologicas.length >= 2) {
            const firstPage = paginasEntradas.find(p => Number.isInteger(p) && p >= 1 && p <= totalPaginasPdf) || null;
            let lastPage = null;
            for (let i = paginasEntradas.length - 1; i >= 0; i--) {
                const p = paginasEntradas[i];
                if (Number.isInteger(p) && p >= 1 && p <= totalPaginasPdf) {
                    lastPage = p;
                    break;
                }
            }
            if (firstPage && lastPage && firstPage > lastPage) {
                entradasCronologicas.reverse();
                paginasEntradas.reverse();
            }
        }

        // Índice leve: páginas iniciais únicas e ordenadas de todos os atos anteriores ao sumário
        const limiteAntesSumario = (Number.isInteger(primeiraPaginaSumario) && primeiraPaginaSumario > 1)
            ? primeiraPaginaSumario - 1
            : totalPaginasPdf;
        const fronteirasSet = new Set();
        for (let i = 0; i < paginasEntradas.length; i++) {
            const p = paginasEntradas[i];
            if (Number.isInteger(p) && p >= 1 && p <= limiteAntesSumario) fronteirasSet.add(p);
        }
        const fronteirasSumario = Array.from(fronteirasSet).sort((a, b) => a - b);

        const decisoesPorInicio = new Map();
        const embargosPorInicio = new Map();
        const contestacoesPorInicio = new Map();
        const recursosPorInicio = new Map();
        const contraminutasPorInicio = new Map();
        const contrarrazoesPorInicio = new Map();
        const despachosPorInicio = new Map();
        const iniciaisPorInicio = new Map();
        const idsPorPaginaInicio = {};
        const metaTituloPorInicio = new Map();
        const paginasFimEstimadoSet = new Set();

        for (let idx = 0; idx < entradasCronologicas.length; idx++) {
            const entrada = entradasCronologicas[idx];
            const inicio = paginasEntradas[idx];
            const colunas = extrairColunasDaEntrada(entrada.itens, entrada.xTipo, entrada.xDocumento, entrada.xId);
            if (inicio && colunas.idPje && !idsPorPaginaInicio[inicio]) {
                idsPorPaginaInicio[inicio] = colunas.idPje;
            }

            if (inicio && inicio >= 1 && inicio <= limiteAntesSumario) {
                const infoTitulo = _escolherTituloLegivelEntrada(colunas);
                const atual = metaTituloPorInicio.get(inicio);
                if (!atual) {
                    metaTituloPorInicio.set(inicio, {
                        titulo: infoTitulo.titulo,
                        tipoNorm: infoTitulo.tipoNorm,
                        prioritario: infoTitulo.prioritario,
                        contagem: 1
                    });
                } else {
                    atual.contagem += 1;
                    if (infoTitulo.titulo && (!atual.titulo || (!atual.prioritario && infoTitulo.prioritario))) {
                        atual.titulo = infoTitulo.titulo;
                        atual.tipoNorm = infoTitulo.tipoNorm;
                        atual.prioritario = infoTitulo.prioritario;
                    }
                }
                // Transparência para links seguintes quebrados (evita afirmar fim exato quando o próximo link falhou)
                if (idx + 1 < paginasEntradas.length && !paginasEntradas[idx + 1]) {
                    paginasFimEstimadoSet.add(inicio);
                }
            }

            const classificacao = classificarEntradaSumario(entrada, entrada.xTipo, entrada.xDocumento, colunas);
            if (!classificacao || !inicio || inicio < 1 || inicio > totalPaginasPdf) continue;

            let fim = null;
            let fimEstimado = false;
            let houveFalhaResolucao = false;
            let houvePaginaMenor = false;
            const maxLookahead = Math.min(entradasCronologicas.length, idx + 1 + MAX_LOOKAHEAD_PROXIMO_DOC);

            for (let k = idx + 1; k < maxLookahead; k++) {
                const proximaPagina = paginasEntradas[k];
                if (!proximaPagina) {
                    // Interrompe imediatamente para não invadir documento intermediário não resolvido
                    houveFalhaResolucao = true;
                    break;
                }
                if (proximaPagina < inicio) {
                    houvePaginaMenor = true;
                    continue;
                }
                if (proximaPagina > inicio) {
                    fim = Math.min(totalPaginasPdf, proximaPagina - 1);
                    break;
                }
            }

            // Fallback de fim só vale no fim real do sumário sem links quebrados nem inversão de páginas
            if (fim === null && !houveFalhaResolucao && !houvePaginaMenor && maxLookahead === entradasCronologicas.length) {
                const limiteFallback = (primeiraPaginaSumario || totalPaginasPdf) - 1;
                fim = Math.min(totalPaginasPdf, Math.max(inicio, limiteFallback));
                fimEstimado = true;
            }

            const registro = { inicio, fim, fimEstimado, ...(colunas.idPje ? { idPje: colunas.idPje } : {}) };

            if (classificacao.categoria === 'decisao') {
                decisoesPorInicio.set(inicio, { ...registro, subtipo: classificacao.subtipo });
            } else if (classificacao.categoria === 'embargos_declaracao') {
                if (!embargosPorInicio.has(inicio)) embargosPorInicio.set(inicio, registro);
            } else if (classificacao.categoria === 'contestacao') {
                if (!contestacoesPorInicio.has(inicio)) contestacoesPorInicio.set(inicio, registro);
            } else if (classificacao.categoria === 'recurso_ordinario') {
                if (!recursosPorInicio.has(inicio)) recursosPorInicio.set(inicio, registro);
            } else if (classificacao.categoria === 'contraminuta') {
                if (!contraminutasPorInicio.has(inicio)) contraminutasPorInicio.set(inicio, registro);
            } else if (classificacao.categoria === 'contrarrazoes') {
                if (!contrarrazoesPorInicio.has(inicio)) contrarrazoesPorInicio.set(inicio, registro);
            } else if (classificacao.categoria === 'despacho') {
                if (!despachosPorInicio.has(inicio)) despachosPorInicio.set(inicio, registro);
            } else if (classificacao.categoria === 'peticao_inicial') {
                if (!iniciaisPorInicio.has(inicio)) iniciaisPorInicio.set(inicio, registro);
            }
        }

        const ordenarPorInicio = (a, b) => a.inicio - b.inicio;
        const todasDecisoes = Array.from(decisoesPorInicio.values()).sort(ordenarPorInicio);
        const todosEmbargos = Array.from(embargosPorInicio.values()).sort(ordenarPorInicio);
        const todasContestacoes = Array.from(contestacoesPorInicio.values()).sort(ordenarPorInicio);
        const todosRecursos = Array.from(recursosPorInicio.values()).sort(ordenarPorInicio);
        const todasContraminutas = Array.from(contraminutasPorInicio.values()).sort(ordenarPorInicio);
        const todasContrarrazoes = Array.from(contrarrazoesPorInicio.values()).sort(ordenarPorInicio);
        const todosDespachos = Array.from(despachosPorInicio.values()).sort(ordenarPorInicio);
        const todasIniciais = Array.from(iniciaisPorInicio.values()).sort(ordenarPorInicio);
        const peticaoInicial = todasIniciais[0] || null;

        const temFimValido = (item) => Number.isInteger(item.fim) && item.fim >= item.inicio;
        const decisoes = todasDecisoes.filter(temFimValido);
        const embargosDeclaracao = todosEmbargos.filter(temFimValido);
        const contestacoes = todasContestacoes.filter(temFimValido);
        const recursosOrdinarios = todosRecursos.filter(temFimValido);
        const contraminutas = todasContraminutas.filter(temFimValido);
        const contrarrazoes = todasContrarrazoes.filter(temFimValido);

        // Decisão mais recente que não seja de embargos (em 2º grau coincide com o Acórdão
        // embargado mais recente; em 1º grau ou após retorno de anulação, captura a Sentença atual)
        const decisaoPrincipal =
            [...todasDecisoes].reverse().find(d => d.subtipo !== 'embargos')
            || todasDecisoes[todasDecisoes.length - 1]
            || null;

        // Retém apenas despachos posteriores à decisão embargada (evita inflar o backup com despachos antigos de 1º grau)
        const corteDespachos = decisaoPrincipal ? decisaoPrincipal.inicio : 0;
        const despachosPosDecisao = todosDespachos.filter(d => temFimValido(d) && d.inicio > corteDespachos);

        const atalhos = {
            acordao: decisaoPrincipal?.inicio ?? null,
            sentenca: decisaoPrincipal?.inicio ?? null,
            contestacao: todasContestacoes[0]?.inicio ?? null,
            contestacaoRe2: todasContestacoes[1]?.inicio ?? null
        };

        const intervalos = {
            acordao: (decisaoPrincipal && temFimValido(decisaoPrincipal)) ? decisaoPrincipal : null,
            sentenca: (decisaoPrincipal && temFimValido(decisaoPrincipal)) ? decisaoPrincipal : null,
            contestacao: (todasContestacoes[0] && temFimValido(todasContestacoes[0])) ? todasContestacoes[0] : null,
            contestacaoRe2: (todasContestacoes[1] && temFimValido(todasContestacoes[1])) ? todasContestacoes[1] : null
        };

        const titulosPorPaginaInicio = {};
        const tiposPorPaginaInicio = {};
        const atosMultiplosPorPagina = {};
        metaTituloPorInicio.forEach((meta, paginaInicio) => {
            if (meta.titulo) titulosPorPaginaInicio[paginaInicio] = meta.titulo;
            if (meta.tipoNorm) tiposPorPaginaInicio[paginaInicio] = meta.tipoNorm;
            if (meta.contagem > 1) atosMultiplosPorPagina[paginaInicio] = meta.contagem;
        });
        const paginasFimEstimado = Array.from(paginasFimEstimadoSet).sort((a, b) => a - b);

        return {
            parserVersion: PARSER_VERSION,
            encontrado: true,
            modoColunaTipo: xTipoGlobal !== null,
            primeiraPaginaSumario,
            totalPaginasPdf,
            fronteirasSumario,
            atalhos,
            intervalos,
            decisoes,
            embargosDeclaracao,
            contestacoes,
            recursosOrdinarios,
            contraminutas,
            contrarrazoes,
            despachosPosDecisao,
            idsPorPaginaInicio,
            titulosPorPaginaInicio,
            tiposPorPaginaInicio,
            atosMultiplosPorPagina,
            paginasFimEstimado,
            peticaoInicial
        };
    }

    async function mapearAtalhos(pdfDoc) {
        const res = await analisarSumario(pdfDoc);
        return res.atalhos;
    }

    return {
        PARSER_VERSION,
        mapearAtalhos,
        analisarSumario,
        _internals: {
            detectarColunasNaPagina,
            extrairColunasDaEntrada,
            classificarEntradaSumario,
            gerarChaveDestino,
            linhaTemAssinaturaData
        }
    };
})();

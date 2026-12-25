/* ================================================
   contrato-manager.js — v2.5.0
   Parâmetros Contratuais Globais (v2) + Confrontação Inteligente
   + Ajuizamento Automático + Prescrição (Lei 14.010/2020 — Tema 46/TST)

   SEPARAÇÃO ESTRITA DE RESPONSABILIDADES:
   - _dados (getDados/setDados):
     ÚNICO estado consumido pelo export-manager.js (IA), com metadados
     de estatuto por campo (camposMeta), períodos extras e unicidade.
   - _draftOficial:
     Cópia transacional da Etapa 0 enquanto o modal está aberto
     (garante atomicidade do botão "Cancelar").
   - _confronto (getConfronto/setConfronto):
     Estado privado de conferência salvo em metadata.contratoConfronto.
     Jamais vaza para a exportação externa.
   ================================================ */
window.ContratoManager = (function () {
    'use strict';

    const STORAGE_KEY_UI = 'juris_contrato_confronto_ui';
    const DEBOUNCE_BACKUP_MS = 450;

    // Suspensão legal da prescrição trabalhista: Lei 14.010/2020 (Tema 46/TST)
    // Período: 12/06/2020 a 30/10/2020 (141 dias corridos, extremos inclusos)
    const MS_POR_DIA = 86400000;
    const INICIO_SUSPENSAO_PANDEMIA_UTC = Date.UTC(2020, 5, 12);
    const FIM_SUSPENSAO_PANDEMIA_UTC = Date.UTC(2020, 9, 30);
    const DIAS_SUSPENSAO_PANDEMIA = 141;

    // Configuração declarativa dos campos confrontáveis
    const CAMPOS_CONFRONTO = Object.freeze([
        { chave: 'inicio', rotulo: 'Data de Admissão', tipo: 'date' },
        { chave: 'fim',    rotulo: 'Data de Demissão', tipo: 'date' },
        { chave: 'funcao', rotulo: 'Função(ões)',      tipo: 'text' }
    ]);

    function _criarEstadoOficialVazio() {
        return {
            v: 2,
            periodos: [{ inicio: '', fim: '', ajuizamento: '', funcao: '' }],
            pedidoUnicidade: false,
            camposMeta: {
                inicio: null,
                fim: null,
                funcao: null,
                ajuizamento: null
            }
        };
    }

    function _criarEstadoConfrontoVazio() {
        return {
            v: 2,
            defesa: 'contesta', // 'contesta' | 'nega_vinculo' | 'revelia'
            autora:       { inicio: '', fim: '', funcao: '' },
            re:           { inicio: '', fim: '', funcao: '' },
            posturaRe:    { inicio: '', fim: '', funcao: '' }, // '' | 'confirma' | 'diverge' | 'silente'
            ajusteManual: { inicio: null, fim: null, funcao: null }, // null | 'incontroverso' | 'controvertido'
            etapaPausada: null // null | 2
        };
    }

    function _clonarDadosOficiais(src) {
        const base = _criarEstadoOficialVazio();
        if (!src || typeof src !== 'object') return base;
        const periodos = Array.isArray(src.periodos) && src.periodos.length > 0
            ? src.periodos.map((p, idx) => idx === 0
                ? { inicio: p.inicio || '', fim: p.fim || '', ajuizamento: p.ajuizamento || '', funcao: p.funcao || '' }
                : { inicio: p.inicio || '', fim: p.fim || '', funcao: p.funcao || '' })
            : base.periodos;

        const metaSrc = src.camposMeta || {};
        return {
            v: 2,
            periodos,
            pedidoUnicidade: Boolean(src.pedidoUnicidade),
            camposMeta: {
                inicio:      metaSrc.inicio      ? { ...metaSrc.inicio }      : null,
                fim:         metaSrc.fim         ? { ...metaSrc.fim }         : null,
                funcao:      metaSrc.funcao      ? { ...metaSrc.funcao }      : null,
                ajuizamento: metaSrc.ajuizamento ? { ...metaSrc.ajuizamento } : null
            }
        };
    }

    // Estado oficial do vínculo (ÚNICO estado lido pelo export-manager.js)
    let _dados = _criarEstadoOficialVazio();
    let _draftOficial = null; // Working copy transacional da Etapa 0 enquanto o modal está aberto
    let _confronto = _criarEstadoConfrontoVazio();
    let _etapaAtual = 0; // 0: Parâmetros | 1: Autora | 2: Ré | 3: Diagnóstico
    let _modalAberto = false;
    let _ajuizamentoEditadoNoModal = false;
    let _autoAjuizamentoSeq = 0;
    let _confrontoSujo = false;
    let _debounceTimer = null;
    let _limparConfirmTimer = null;
    let _delegacaoDiagnosticoVinculada = false;
    let _delegacaoExtrasVinculada = false;

    /* ── Utilitários Privados ────────────────────────── */

    function _alvoOficialEdicao() {
        return _draftOficial || _dados;
    }

    function _periodoPrincipal(obj = _dados) {
        if (!obj.periodos || obj.periodos.length === 0) {
            obj.periodos = [{ inicio: '', fim: '', ajuizamento: '', funcao: '' }];
        }
        return obj.periodos[0];
    }

    function _isModoConfrontoHabilitadoUI() {
        try {
            return localStorage.getItem(STORAGE_KEY_UI) === 'true';
        } catch {
            return false;
        }
    }

    function _salvarModoConfrontoUI(ativo) {
        try {
            localStorage.setItem(STORAGE_KEY_UI, ativo ? 'true' : 'false');
        } catch { /* fallback silencioso */ }
    }

    function _escaparSeguro(str) {
        if (!str) return '';
        if (window.TopicsManager && typeof window.TopicsManager.escaparHTML === 'function') {
            return window.TopicsManager.escaparHTML(str);
        }
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _formatarDataBR(dataISO) {
        if (!dataISO) return null;
        const partes = dataISO.split('-');
        if (partes.length !== 3) return dataISO;
        return `${partes[2]}/${partes[1]}/${partes[0]}`;
    }

    function _normalizarTexto(str) {
        return String(str || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^\p{L}\p{N}]+/gu, ' ')
            .trim()
            .toLowerCase();
    }

    /**
     * Analisa listas de funções associando cada observação entre parênteses
     * ao seu cargo específico:
     * - Não quebra vírgulas dentro de parênteses (ex: "Encarregado (manutenção, limpeza)").
     * - Preserva a conjunção " e " em cargos da CBO (ex: "Auxiliar de Carga e Descarga").
     * - Distingue "A (2019); B" de "A; B (2019)" via mapa cargo -> conjunto de anotações.
     */
    function _analisarFuncoesTexto(str) {
        const bruto = String(str || '');
        const tokensParenteses = [];
        const marcado = bruto.replace(/\(([^)]*)\)/g, (_, conteudo) => {
            const idx = tokensParenteses.length;
            tokensParenteses.push(_normalizarTexto(conteudo));
            return ` __JP${idx}__ `;
        });

        const segmentos = marcado.split(/[;\n\/|,]+/);
        const cargosMap = new Map();
        let possuiAlgumaAnotacao = false;

        segmentos.forEach(seg => {
            const notasDoSegmento = [];
            const semMarcador = seg.replace(/__JP(\d+)__/g, (_, i) => {
                const nota = tokensParenteses[Number(i)];
                if (nota) notasDoSegmento.push(nota);
                return ' ';
            });

            let cargoBase = _normalizarTexto(semMarcador);
            // Fallback: se o segmento inteiro estava dentro de parênteses, trata-o como cargo-base
            if (!cargoBase && notasDoSegmento.length > 0) {
                cargoBase = notasDoSegmento.join(' ');
                notasDoSegmento.length = 0;
            }
            if (!cargoBase) return;

            if (!cargosMap.has(cargoBase)) cargosMap.set(cargoBase, new Set());
            const setNotas = cargosMap.get(cargoBase);
            notasDoSegmento.forEach(n => {
                setNotas.add(n);
                possuiAlgumaAnotacao = true;
            });
        });

        return {
            cargosBase: new Set(cargosMap.keys()),
            cargosMap,
            possuiAlgumaAnotacao
        };
    }

    function _conjuntosIguais(setA, setB) {
        return setA.size === setB.size && [...setA].every(x => setB.has(x));
    }

    function _anotacoesPorCargoIguais(fA, fR) {
        for (const cargo of fA.cargosBase) {
            const notasA = fA.cargosMap.get(cargo) || new Set();
            const notasR = fR.cargosMap.get(cargo) || new Set();
            if (!_conjuntosIguais(notasA, notasR)) return false;
        }
        return true;
    }

    function _valoresEfetivamenteEquivalentes(campoConfig, valA, valR) {
        if (!valA || !valR) return false;
        if (campoConfig.tipo === 'date') return valA === valR;
        const fA = _analisarFuncoesTexto(valA);
        const fR = _analisarFuncoesTexto(valR);
        return fA.cargosBase.size > 0 &&
            _conjuntosIguais(fA.cargosBase, fR.cargosBase) &&
            _anotacoesPorCargoIguais(fA, fR);
    }

    /**
     * Aritmética civil exata entre duas datas ISO.
     */
    function _calcularDiferencaCalendario(isoA, isoB) {
        const dA = new Date(isoA + 'T00:00:00');
        const dB = new Date(isoB + 'T00:00:00');
        if (isNaN(dA) || isNaN(dB)) return null;

        const [menor, maior] = dA <= dB ? [dA, dB] : [dB, dA];
        const totalDias = Math.round((maior - menor) / (1000 * 60 * 60 * 24));

        let anos = maior.getFullYear() - menor.getFullYear();
        let meses = maior.getMonth() - menor.getMonth();
        let dias = maior.getDate() - menor.getDate();

        if (dias < 0) {
            meses--;
            const ultimoDiaMesAnterior = new Date(maior.getFullYear(), maior.getMonth(), 0).getDate();
            dias += ultimoDiaMesAnterior;
        }
        if (meses < 0) {
            anos--;
            meses += 12;
        }

        const partes = [];
        if (anos > 0) partes.push(`${anos} ano${anos > 1 ? 's' : ''}`);
        if (meses > 0) partes.push(`${meses} ${meses > 1 ? 'meses' : 'mês'}`);
        if (dias > 0 || partes.length === 0) partes.push(`${dias} dia${dias !== 1 ? 's' : ''}`);

        return { anos, meses, dias, totalDias, texto: partes.join(', ') };
    }

    /* ── Aritmética de Calendário UTC & Motor Prescricional (Tema 46/TST) ── */

    function _isoParaUTC(iso) {
        if (!iso || typeof iso !== 'string') return null;
        const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return null;
        const a = parseInt(m[1], 10);
        const mes = parseInt(m[2], 10);
        const d = parseInt(m[3], 10);
        const ms = Date.UTC(a, mes - 1, d);
        const dt = new Date(ms);
        if (dt.getUTCFullYear() !== a || dt.getUTCMonth() !== (mes - 1) || dt.getUTCDate() !== d) return null;
        return ms;
    }

    function _utcParaISO(utcMs) {
        const dt = new Date(utcMs);
        const a = dt.getUTCFullYear();
        const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const d = String(dt.getUTCDate()).padStart(2, '0');
        return `${a}-${m}-${d}`;
    }

    function _somarAnosUTC(iso, deltaAnos) {
        const ms = _isoParaUTC(iso);
        if (ms === null) return null;
        const dt = new Date(ms);
        const anoAlvo = dt.getUTCFullYear() + deltaAnos;
        const mes = dt.getUTCMonth();
        const dia = dt.getUTCDate();
        const ultimoDiaMes = new Date(Date.UTC(anoAlvo, mes + 1, 0)).getUTCDate();
        return Date.UTC(anoAlvo, mes, Math.min(dia, ultimoDiaMes));
    }

    function _avaliarBienalContrato(fimISO, ajuizamentoISO) {
        const fimMs = _isoParaUTC(fimISO);
        const ajuizMs = _isoParaUTC(ajuizamentoISO);
        if (fimMs === null || ajuizMs === null) return null;

        const limiteBaseMs = _somarAnosUTC(fimISO, 2);
        let limiteEfetivoMs = limiteBaseMs;
        let incidiuPandemia = false;

        if (fimMs < INICIO_SUSPENSAO_PANDEMIA_UTC && limiteBaseMs >= INICIO_SUSPENSAO_PANDEMIA_UTC) {
            limiteEfetivoMs = limiteBaseMs + (DIAS_SUSPENSAO_PANDEMIA * MS_POR_DIA);
            incidiuPandemia = true;
        } else if (fimMs >= INICIO_SUSPENSAO_PANDEMIA_UTC && fimMs <= FIM_SUSPENSAO_PANDEMIA_UTC) {
            // Prazo bienal inicia curso somente após 30/10/2020 (31/10/2020 -> limite 31/10/2022)
            limiteEfetivoMs = Date.UTC(2022, 9, 31);
            incidiuPandemia = true;
        }

        const diasExcedentes = Math.round((ajuizMs - limiteEfetivoMs) / MS_POR_DIA);
        const risco = diasExcedentes > 0;
        const zonaAvisoPrevio = risco && diasExcedentes <= 93;

        return {
            risco,
            diasExcedentes,
            zonaAvisoPrevio,
            incidiuPandemia,
            limiteISO: _utcParaISO(limiteEfetivoMs)
        };
    }

    function _calcularMarcoQuinquenal(ajuizamentoISO) {
        const ajuizMs = _isoParaUTC(ajuizamentoISO);
        if (ajuizMs === null) return null;

        const marcoBaseMs = _somarAnosUTC(ajuizamentoISO, -5);
        let marcoEfetivoMs = marcoBaseMs;
        let incidiuPandemia = false;

        if (ajuizMs >= INICIO_SUSPENSAO_PANDEMIA_UTC && ajuizMs <= FIM_SUSPENSAO_PANDEMIA_UTC) {
            marcoEfetivoMs = Date.UTC(2015, 5, 12);
            incidiuPandemia = true;
        } else if (ajuizMs > FIM_SUSPENSAO_PANDEMIA_UTC && marcoBaseMs <= FIM_SUSPENSAO_PANDEMIA_UTC) {
            marcoEfetivoMs = marcoBaseMs - (DIAS_SUSPENSAO_PANDEMIA * MS_POR_DIA);
            incidiuPandemia = true;
        }

        return {
            marcoISO: _utcParaISO(marcoEfetivoMs),
            incidiuPandemia
        };
    }

    /**
     * Avalia prescrição bienal por contrato (sem unicidade) e, se houver pedido de unicidade,
     * avalia também o cenário unificado (último término), jamais escondendo bienal de vínculo anterior.
     */
    function _avaliarPrescricaoCompleta(fonteDados = _dados) {
        const p0 = _periodoPrincipal(fonteDados);
        const ajuizamento = (p0.ajuizamento || '').trim();
        const quinquenal = _calcularMarcoQuinquenal(ajuizamento);

        const contratosAvaliados = (fonteDados.periodos || [])
            .map((per, idx) => {
                const bienal = per.fim && ajuizamento ? _avaliarBienalContrato(per.fim, ajuizamento) : null;
                return { indice: idx + 1, inicio: per.inicio || '', fim: per.fim || '', bienal };
            })
            .filter(c => c.bienal !== null);

        const contratosComRisco = contratosAvaliados.filter(c => c.bienal.risco);
        let cenarioUnicidadeReconhecida = null;

        if (fonteDados.pedidoUnicidade && (fonteDados.periodos || []).length > 1 && ajuizamento) {
            const finsOrdenados = fonteDados.periodos.map(x => x.fim).filter(Boolean).sort();
            const ultimoFim = finsOrdenados[finsOrdenados.length - 1] || null;
            if (ultimoFim) {
                cenarioUnicidadeReconhecida = {
                    ultimoFim,
                    bienal: _avaliarBienalContrato(ultimoFim, ajuizamento)
                };
            }
        }

        const incidiuPandemia = Boolean(
            quinquenal?.incidiuPandemia ||
            contratosAvaliados.some(c => c.bienal.incidiuPandemia) ||
            cenarioUnicidadeReconhecida?.bienal?.incidiuPandemia
        );

        return {
            ajuizamento,
            quinquenal,
            contratosAvaliados,
            contratosComRisco,
            cenarioUnicidadeReconhecida,
            temAlgumRiscoBienal: contratosComRisco.length > 0,
            incidiuPandemia
        };
    }

    function _confrontoPossuiDados() {
        if (_confronto.defesa !== 'contesta') return true;
        return CAMPOS_CONFRONTO.some(({ chave }) =>
            Boolean(_confronto.autora[chave] || _confronto.re[chave] || _confronto.posturaRe[chave] || _confronto.ajusteManual[chave])
        );
    }

    /* ── Persistência Segura (Debounce + Flush Único) ── */

    function _cancelarPersistenciaPendente() {
        if (_debounceTimer) {
            clearTimeout(_debounceTimer);
            _debounceTimer = null;
        }
    }

    function _marcarConfrontoSujo() {
        _confrontoSujo = true;
        _cancelarPersistenciaPendente();
        _debounceTimer = setTimeout(() => {
            _debounceTimer = null;
            if (_confrontoSujo && typeof salvarBackupAutomatico === 'function') {
                _confrontoSujo = false;
                salvarBackupAutomatico();
            }
        }, DEBOUNCE_BACKUP_MS);
    }

    function _flushPersistenciaConfronto() {
        _cancelarPersistenciaPendente();
        if (_confrontoSujo && typeof salvarBackupAutomatico === 'function') {
            _confrontoSujo = false;
            salvarBackupAutomatico();
        }
    }

    function _resetarBotaoLimpar() {
        if (_limparConfirmTimer) {
            clearTimeout(_limparConfirmTimer);
            _limparConfirmTimer = null;
        }
        const btn = document.getElementById('btn-confronto-limpar');
        if (btn) {
            btn.dataset.confirming = 'false';
            btn.textContent = 'Limpar confronto';
            btn.classList.remove('is-confirming');
        }
    }

    /* ── Motor de Diagnóstico Jurídico Determinístico ── */

    function _analisarCampo(campoConfig) {
        const { chave, tipo } = campoConfig;
        const valAutora = (_confronto.autora[chave] || '').trim();
        const valRe = (_confronto.re[chave] || '').trim();
        const postura = _confronto.posturaRe[chave] || '';
        const defesa = _confronto.defesa || 'contesta';
        const ajuste = _confronto.ajusteManual[chave];

        let resultado = null;

        // 1. Base fática ausente na inicial
        if (!valAutora) {
            resultado = {
                status: 'pendente',
                tag: 'Pendente (Inicial)',
                detalhe: valRe
                    ? 'Apenas a Parte Ré informou este campo. Registre a alegação da inicial na Etapa 1 para concluir o confronto.'
                    : 'Falta informar a alegação da petição inicial na Etapa 1.',
                alertaAvisoPrevio: false,
                valorIncontroverso: null
            };
        }
        // 2. Revelia (Art. 844 da CLT)
        else if (defesa === 'revelia') {
            resultado = {
                status: 'presuncao',
                tag: 'Presunção (Revelia)',
                detalhe: 'Revelia da reclamada (art. 844 da CLT). Presunção relativa de veracidade dos fatos da inicial, a ser sopesada com a prova pré-constituída nos autos.',
                alertaAvisoPrevio: false,
                valorIncontroverso: null
            };
        }
        // 3. Negativa de vínculo empregatício (Art. 341, III, do CPC)
        else if (defesa === 'nega_vinculo') {
            resultado = {
                status: 'controvertido',
                tag: 'Controvertido (Nega Vínculo)',
                detalhe: 'A defesa nega a relação de emprego (art. 341, III, do CPC), tornando o marco contratual controvertido — salvo se a defesa admitir a prestação de serviços no mesmo período (ajuste manualmente abaixo se for o caso).',
                alertaAvisoPrevio: false,
                valorIncontroverso: null
            };
        }
        // 4. Contestação comum — postura explícita da Ré
        else if (postura === 'silente') {
            resultado = {
                status: 'presuncao',
                tag: 'Não Impugnado',
                detalhe: 'Ausência de impugnação específica (art. 341 do CPC). Presunção relativa de veracidade — conferir exceções legais e conjunto probatório.',
                alertaAvisoPrevio: false,
                valorIncontroverso: null
            };
        }
        else if (postura === 'confirma' && (!valRe || valRe === valAutora)) {
            resultado = {
                status: 'incontroverso',
                tag: 'Incontroverso',
                detalhe: 'Fato admitido pela defesa como incontroverso (art. 374, III, do CPC).',
                alertaAvisoPrevio: false,
                valorIncontroverso: valAutora
            };
        }
        else if (!valRe) {
            resultado = {
                status: 'pendente',
                tag: 'Pendente (Defesa)',
                detalhe: 'Aguardando preenchimento da Contestação na Etapa 2 (informe o dado ou clique em "Confirma" / "Não impugnou").',
                alertaAvisoPrevio: false,
                valorIncontroverso: null
            };
        }
        // 5. Comparação objetiva de Datas
        else if (tipo === 'date') {
            if (valAutora === valRe) {
                resultado = {
                    status: 'incontroverso',
                    tag: 'Incontroverso',
                    detalhe: 'Datas coincidentes entre Inicial e Contestação (art. 374, III, do CPC).',
                    alertaAvisoPrevio: false,
                    valorIncontroverso: valAutora
                };
            } else {
                const diff = _calcularDiferencaCalendario(valAutora, valRe);
                const possivelAvisoPrevio = chave === 'fim' && diff && diff.totalDias >= 28 && diff.totalDias <= 93;
                resultado = {
                    status: 'controvertido',
                    tag: 'Controvertido',
                    detalhe: diff
                        ? `Divergência de ${diff.texto} (${diff.totalDias} dias) entre Inicial e Contestação.`
                        : 'Datas divergentes entre as partes.',
                    alertaAvisoPrevio: possivelAvisoPrevio,
                    valorIncontroverso: null
                };
            }
        }
        // 6. Comparação inteligente de Funções (em duas camadas por cargo)
        else {
            const fA = _analisarFuncoesTexto(valAutora);
            const fR = _analisarFuncoesTexto(valRe);

            if (fA.cargosBase.size === 0 || fR.cargosBase.size === 0) {
                resultado = {
                    status: 'pendente',
                    tag: 'Pendente (Texto Inválido)',
                    detalhe: 'Um dos campos contém apenas pontuação/símbolos. Revise os textos informados.',
                    alertaAvisoPrevio: false,
                    valorIncontroverso: null
                };
            } else if (_conjuntosIguais(fA.cargosBase, fR.cargosBase)) {
                const notasIguais = _anotacoesPorCargoIguais(fA, fR);
                const ambosTemNotas = fA.possuiAlgumaAnotacao && fR.possuiAlgumaAnotacao;

                if (!notasIguais && ambosTemNotas) {
                    resultado = {
                        status: 'controvertido',
                        tag: 'Controvertido (Sugerido)',
                        detalhe: 'Os cargos-base coincidem, mas as observações entre parênteses (ex.: períodos ou atribuições por cargo) divergem. Confirme manualmente abaixo.',
                        alertaAvisoPrevio: false,
                        valorIncontroverso: null
                    };
                } else {
                    const detalheTexto = notasIguais
                        ? 'As funções coincidem integralmente após normalização de acentos e espaçamento.'
                        : 'Cargos-base coincidem (uma das partes inclui observação complementar entre parênteses).';
                    resultado = {
                        status: 'incontroverso',
                        tag: 'Incontroverso (Sugerido)',
                        detalhe: detalheTexto,
                        alertaAvisoPrevio: false,
                        valorIncontroverso: notasIguais ? valAutora : null
                    };
                }
            } else {
                const aContemR = [...fR.cargosBase].every(x => fA.cargosBase.has(x));
                const rContemA = [...fA.cargosBase].every(x => fR.cargosBase.has(x));
                resultado = {
                    status: 'controvertido',
                    tag: 'Controvertido (Sugerido)',
                    detalhe: (aContemR || rContemA)
                        ? 'Uma lista de funções engloba a outra — verificar evolução funcional, desvio ou acúmulo de função.'
                        : 'Descrições distintas entre as partes. Se forem funções sinônimas, ajuste manualmente abaixo.',
                    alertaAvisoPrevio: false,
                    valorIncontroverso: null
                };
            }
        }

        // 7. Precedência absoluta do ajuste manual do assessor
        if (ajuste === 'incontroverso') {
            const haDoisValoresDiferentes = Boolean(valAutora && valRe && !_valoresEfetivamenteEquivalentes(campoConfig, valAutora, valRe));
            resultado = {
                ...resultado,
                status: 'incontroverso',
                tag: 'Incontroverso (Manual)',
                ajustadoManualmente: true,
                valorIncontroverso: haDoisValoresDiferentes ? null : (valAutora || valRe || null)
            };
        } else if (ajuste === 'controvertido') {
            resultado = {
                ...resultado,
                status: 'controvertido',
                tag: 'Controvertido (Manual)',
                ajustadoManualmente: true,
                valorIncontroverso: null
            };
        }

        return resultado;
    }

    /**
     * Conferência cruzada passiva contra a Etapa 0 (somente quando há valor incontroverso unívoco).
     */
    function _detectarDivergenciaComOficial(campoConfig, analise) {
        if (analise.status !== 'incontroverso' || !analise.valorIncontroverso) return null;
        const valorOficial = (_periodoPrincipal(_dados)[campoConfig.chave] || '').trim();
        if (!valorOficial) return null;

        if (campoConfig.tipo === 'date') {
            if (valorOficial !== analise.valorIncontroverso) {
                return `O Parâmetro Oficial salvo (${_formatarDataBR(valorOficial)}) difere do ponto incontroverso (${_formatarDataBR(analise.valorIncontroverso)}).`;
            }
        } else {
            const fOficial = _analisarFuncoesTexto(valorOficial);
            const fIncontr = _analisarFuncoesTexto(analise.valorIncontroverso);
            if (!_conjuntosIguais(fOficial.cargosBase, fIncontr.cargosBase)) {
                return 'A Função nos Parâmetros Oficiais difere da função marcada como incontroversa.';
            }
        }
        return null;
    }

    /* ── Hidratação e Sincronização de UI ────────────── */

    function _atualizarCtaEIndicadores() {
        const ativoUI = _isModoConfrontoHabilitadoUI();
        const temDados = _confrontoPossuiDados();

        const toggle = document.getElementById('toggle-contrato-confronto');
        const wrapper = document.getElementById('contrato-confronto-cta-wrapper');
        const dotCta = document.getElementById('badge-confronto-status');
        const dotHeader = document.getElementById('badge-confronto-header-dot');

        if (toggle) toggle.checked = ativoUI;
        if (wrapper) wrapper.style.display = ativoUI ? 'block' : 'none';
        if (dotCta) dotCta.style.display = temDados ? 'inline-block' : 'none';
        if (dotHeader) dotHeader.style.display = (!ativoUI && temDados) ? 'inline-block' : 'none';
    }

    function _sincronizarReferenciasAutoraNaEtapa2() {
        CAMPOS_CONFRONTO.forEach(({ chave, tipo }) => {
            const refEl = document.getElementById(`ref-autora-${chave}`);
            if (!refEl) return;
            const val = (_confronto.autora[chave] || '').trim();
            if (!val) {
                refEl.textContent = 'Inicial: não informado';
                refEl.classList.add('is-empty');
            } else {
                const exib = tipo === 'date' ? _formatarDataBR(val) : val;
                refEl.textContent = `Inicial: ${exib}`;
                refEl.classList.remove('is-empty');
            }
        });
    }

    function _sincronizarEtapa2UI() {
        const defesa = _confronto.defesa || 'contesta';
        document.querySelectorAll('input[name="contrato_defesa_global"]').forEach(r => {
            r.checked = (r.value === defesa);
        });

        const avisoEl = document.getElementById('contrato-defesa-global-aviso');
        const camposWrapper = document.getElementById('contrato-re-campos-wrapper');

        if (defesa === 'nega_vinculo') {
            if (camposWrapper) camposWrapper.style.display = 'none';
            if (avisoEl) {
                avisoEl.style.display = 'block';
                avisoEl.textContent = 'Defesa nega a relação de emprego (art. 341, III, do CPC). Os marcos alegados na inicial serão classificados como controvertidos — salvo se a defesa admitir a prestação de serviços no mesmo período (você poderá ajustar manualmente no Diagnóstico).';
            }
        } else if (defesa === 'revelia') {
            if (camposWrapper) camposWrapper.style.display = 'none';
            if (avisoEl) {
                avisoEl.style.display = 'block';
                avisoEl.textContent = 'Reclamada revel (art. 844 da CLT). Os fatos alegados na inicial serão sinalizados sob presunção relativa de veracidade no diagnóstico.';
            }
        } else {
            if (camposWrapper) camposWrapper.style.display = 'flex';
            if (avisoEl) avisoEl.style.display = 'none';
        }

        _sincronizarReferenciasAutoraNaEtapa2();

        CAMPOS_CONFRONTO.forEach(({ chave }) => {
            const input = document.getElementById(`input-confronto-re-${chave}`);
            const postura = _confronto.posturaRe[chave] || '';

            if (input) {
                input.value = _confronto.re[chave] || '';
                input.disabled = (postura === 'silente');
                input.classList.toggle('is-confirmed-input', postura === 'confirma');
            }

            document.querySelectorAll(`.btn-postura[data-field="${chave}"]`).forEach(btn => {
                btn.classList.toggle('is-selected', btn.dataset.postura === postura);
            });
        });
    }

    function _hidratarInputsConfronto() {
        CAMPOS_CONFRONTO.forEach(({ chave }) => {
            const elA = document.getElementById(`input-confronto-autora-${chave}`);
            if (elA) elA.value = _confronto.autora[chave] || '';
        });
        _sincronizarEtapa2UI();
    }

    /* ── Utilitários de Fluxo e Feedback de Persistência ── */

    function _autoraPossuiDados() {
        return CAMPOS_CONFRONTO.some(({ chave }) => Boolean((_confronto.autora[chave] || '').trim()));
    }

    function _rePossuiPendencia() {
        if (_confronto.defesa !== 'contesta') return false;
        return CAMPOS_CONFRONTO.some(({ chave }) => {
            if (!(_confronto.autora[chave] || '').trim()) return false;
            const temRe = Boolean((_confronto.re[chave] || '').trim());
            const postura = _confronto.posturaRe[chave] || '';
            return !temRe && postura !== 'confirma' && postura !== 'silente';
        });
    }

    function _resolverEtapaConfrontoIdeal() {
        if (_confronto.etapaPausada === 2) return 2;
        if (_autoraPossuiDados() && _rePossuiPendencia()) return 2;
        if (_autoraPossuiDados() && !_rePossuiPendencia()) return 3;
        return 1;
    }

    function _obterPaginaContestacao() {
        const iv = window.PecaContextManager?.obterIntervaloPeca?.('contestacao');
        if (iv && Number.isInteger(iv.inicio) && iv.inicio > 0) return iv.inicio;
        const cfg = window.ShortcutManager?.getState?.()?.contestacao;
        const pag = typeof cfg === 'number' ? cfg : (!cfg?.isCustom ? cfg?.page : null);
        return (Number.isInteger(pag) && pag > 0) ? pag : null;
    }

    function _valorOficialEquivalente(campoConfig, valorCandidato, fonteDados = _alvoOficialEdicao()) {
        if (!valorCandidato) return false;
        const atual = (_periodoPrincipal(fonteDados)[campoConfig.chave] || '').trim();
        if (!atual) return false;
        return _valoresEfetivamenteEquivalentes(campoConfig, atual, valorCandidato);
    }

    function _notificarPersistencia(msgComBackup, msgSemBackup, tipo = 'sucesso') {
        if (typeof exibirToast !== 'function') return;
        const ativo = Boolean(window.BackupManager?.isAtivo?.());
        exibirToast(ativo ? msgComBackup : msgSemBackup, tipo);
    }

    function _atualizarBotaoPausaEtapa1() {
        const btnPausa1 = document.getElementById('btn-confronto-pausar-etapa1');
        if (!btnPausa1) return;
        const pagCont = _obterPaginaContestacao();
        if (pagCont && window.PdfEngine?.getPdfDoc?.()) {
            const fl = window.PdfEngine.getDisplayLabel?.(pagCont) || pagCont;
            btnPausa1.textContent = `Ir p/ Defesa (fl. ${fl})`;
        } else {
            btnPausa1.textContent = 'Ler PDF';
        }
    }

    /* ── Destaques Fiéis na Etapa 0 + Radar Prescricional ── */

    function _renderizarRadarPrescricao(fonteDados = _alvoOficialEdicao()) {
        const box = document.getElementById('contrato-prescricao-radar');
        if (!box) return;

        const info = _avaliarPrescricaoCompleta(fonteDados);
        if (!info.quinquenal && info.contratosAvaliados.length === 0) {
            box.hidden = true;
            box.innerHTML = '';
            return;
        }

        const linhas = [];
        if (info.quinquenal) {
            const notaPand = info.quinquenal.incidiuPandemia ? ' (com +141 dias da Lei 14.010/2020 — Tema 46/TST)' : '';
            linhas.push(`<div class="contrato-prescricao-line"><span>📅 <strong>Marco quinquenal estimado:</strong> ${_formatarDataBR(info.quinquenal.marcoISO)}${notaPand}</span></div>`);
        }

        if (info.cenarioUnicidadeReconhecida) {
            const rec = info.cenarioUnicidadeReconhecida.bienal;
            const statusRec = rec.risco
                ? `⚠ Risco bienal mesmo com unicidade (último término ${_formatarDataBR(info.cenarioUnicidadeReconhecida.ultimoFim)})`
                : `✔ Se unicidade reconhecida: sem bienal (último término ${_formatarDataBR(info.cenarioUnicidadeReconhecida.ultimoFim)})`;
            linhas.push(`<div class="contrato-prescricao-line"><span>${statusRec}</span></div>`);

            if (info.contratosComRisco.length > 0) {
                const nums = info.contratosComRisco.map(c => `${c.indice}º vínculo (${_formatarDataBR(c.fim)})`).join(', ');
                linhas.push(`<div class="contrato-prescricao-line"><span>⚠ <strong>Se unicidade rejeitada:</strong> possível bienal em ${nums}.</span></div>`);
            }
        } else if (info.contratosComRisco.length > 0) {
            info.contratosComRisco.forEach(c => {
                const prefixo = fonteDados.periodos.length > 1 ? `${c.indice}º vínculo: ` : '';
                const avisoProj = c.bienal.zonaAvisoPrevio ? ' — conferir projeção do aviso prévio (OJ 83 SDI-1/TST)' : '';
                linhas.push(`<div class="contrato-prescricao-line"><span>⚠ <strong>${prefixo}Possível prescrição bienal</strong> (limite ${_formatarDataBR(c.bienal.limiteISO)}${avisoProj}).</span></div>`);
            });
        } else if (info.contratosAvaliados.length > 0) {
            const notaPand = info.contratosAvaliados.some(c => c.bienal.incidiuPandemia)
                ? ' (considerando suspensão da Lei 14.010/2020)'
                : '';
            linhas.push(`<div class="contrato-prescricao-line"><span>✔ <strong>Bienal:</strong> ajuizamento dentro do biênio${notaPand}.</span></div>`);
        }

        if (info.incidiuPandemia) {
            linhas.push('<div class="contrato-prescricao-note">ℹ️ Referência auxiliar sujeita a conferência (aviso prévio projetado, causas interruptivas e suspensão de 12/06/2020 a 30/10/2020 — Tema 46/TST).</div>');
        }

        box.innerHTML = linhas.join('');
        box.classList.toggle('has-risk', info.temAlgumRiscoBienal);
        box.classList.toggle('has-pandemic-note', info.incidiuPandemia);
        box.hidden = false;
    }

    function _atualizarDestaquesEtapa0() {
        const fonte = _alvoOficialEdicao();
        const p0 = _periodoPrincipal(fonte);
        const exibir = _isModoConfrontoHabilitadoUI() && _confrontoPossuiDados();
        const statusClasses = [
            'is-status-controvertido', 'is-status-incontroverso',
            'is-status-pronto-aplicar', 'is-status-divergente-oficial',
            'is-status-presuncao', 'is-status-pendente'
        ];

        let qtdControvertidos = 0;
        let qtdIncontroversos = 0;

        CAMPOS_CONFRONTO.forEach(campo => {
            const row = document.querySelector(`.contrato-field-row[data-contrato-field="${campo.chave}"]`);
            const pill = document.getElementById(`badge-field-status-${campo.chave}`);
            const btnSync = document.getElementById(`btn-quick-sync-${campo.chave}`);
            const hint = document.getElementById(`confronto-inline-hint-${campo.chave}`);
            if (!row) return;

            row.classList.remove(...statusClasses);
            if (btnSync) btnSync.hidden = true;

            if (!exibir) {
                if (pill) pill.hidden = true;
                if (hint) { hint.hidden = true; hint.textContent = ''; }
                return;
            }

            const analise = _analisarCampo(campo);
            const valorOficial = (p0[campo.chave] || '').trim();
            if (analise.status === 'controvertido') qtdControvertidos++;
            if (analise.status === 'incontroverso') qtdIncontroversos++;

            if (analise.status === 'incontroverso' && analise.valorIncontroverso) {
                const coincide = _valorOficialEquivalente(campo, analise.valorIncontroverso, fonte);
                const valFmt = campo.tipo === 'date' ? _formatarDataBR(analise.valorIncontroverso) : analise.valorIncontroverso;

                if (coincide) {
                    row.classList.add('is-status-incontroverso');
                    if (pill) { pill.hidden = false; pill.textContent = '✔ Incontroverso'; }
                    if (hint) { hint.hidden = true; hint.textContent = ''; }
                } else if (!valorOficial) {
                    // NÃO pinta de verde enquanto o campo oficial estiver vazio
                    row.classList.add('is-status-pronto-aplicar');
                    if (pill) { pill.hidden = false; pill.textContent = 'Incontroverso (não aplicado)'; }
                    if (btnSync) { btnSync.hidden = false; btnSync.textContent = '✔ Aplicar'; btnSync.title = `Preencher com ${valFmt}`; }
                    if (hint) { hint.hidden = true; hint.textContent = ''; }
                } else {
                    // Valor oficial difere do incontroverso -> Âmbar
                    row.classList.add('is-status-divergente-oficial');
                    if (pill) { pill.hidden = false; pill.textContent = '⚠ Diverge do confronto'; }
                    if (btnSync) { btnSync.hidden = false; btnSync.textContent = '↻ Sincronizar'; btnSync.title = `Atualizar para ${valFmt}`; }
                    if (hint) { hint.textContent = `Valor incontroverso no confronto: ${valFmt}`; hint.hidden = false; }
                }
            } else if (analise.status === 'incontroverso') {
                // Ajuste manual com 2 valores distintos (ex.: aviso prévio) -> verde só se coincidir com um deles
                const vA = (_confronto.autora[campo.chave] || '').trim();
                const vR = (_confronto.re[campo.chave] || '').trim();
                const alinhado = _valorOficialEquivalente(campo, vA, fonte) || _valorOficialEquivalente(campo, vR, fonte);
                row.classList.add(alinhado ? 'is-status-incontroverso' : 'is-status-divergente-oficial');
                if (pill) { pill.hidden = false; pill.textContent = alinhado ? '✔ Incontroverso (Manual)' : '⚠ Conferir no Diagnóstico'; }
                if (hint) { hint.hidden = true; hint.textContent = ''; }
            } else if (analise.status === 'controvertido') {
                row.classList.add('is-status-controvertido');
                if (pill) { pill.hidden = false; pill.textContent = `⚡ ${analise.tag}`; }
                if (hint) {
                    const vA = (_confronto.autora[campo.chave] || '').trim();
                    const vR = (_confronto.re[campo.chave] || '').trim();
                    const fA = vA ? (campo.tipo === 'date' ? _formatarDataBR(vA) : vA) : 'não inf.';
                    const fR = _confronto.defesa === 'nega_vinculo'
                        ? 'nega vínculo'
                        : (vR ? (campo.tipo === 'date' ? _formatarDataBR(vR) : vR) : 'não inf.');
                    hint.textContent = `Confronto — Inicial: ${fA} × Defesa: ${fR}`;
                    hint.hidden = false;
                }
            } else if (analise.status === 'presuncao') {
                row.classList.add('is-status-presuncao');
                if (pill) { pill.hidden = false; pill.textContent = `◐ ${analise.tag}`; }
                if (hint) { hint.hidden = true; hint.textContent = ''; }
            } else {
                row.classList.add('is-status-pendente');
                if (pill) { pill.hidden = false; pill.textContent = `— ${analise.tag}`; }
                if (hint) { hint.hidden = true; hint.textContent = ''; }
            }
        });

        const ctaLabel = document.getElementById('btn-verificar-controversia-label');
        if (ctaLabel) {
            if (!_confrontoPossuiDados()) {
                ctaLabel.textContent = 'Verificar Controvérsia dos Dados';
            } else if (_autoraPossuiDados() && _rePossuiPendencia()) {
                ctaLabel.textContent = 'Continuar Confronto: Preencher Parte Ré →';
            } else {
                const resumo = [];
                if (qtdControvertidos > 0) resumo.push(`${qtdControvertidos} controv.`);
                if (qtdIncontroversos > 0) resumo.push(`${qtdIncontroversos} incontrov.`);
                ctaLabel.textContent = resumo.length > 0
                    ? `Ver Diagnóstico (${resumo.join(' · ')})`
                    : 'Abrir Diagnóstico de Controvérsia';
            }
        }

        _atualizarBotaoPausaEtapa1();
        _renderizarRadarPrescricao(fonte);
    }

    function _atualizarBadgeAjuizamento(fonteDados = _alvoOficialEdicao()) {
        const badge = document.getElementById('badge-ajuizamento-auto');
        if (!badge) return;
        const meta = fonteDados.camposMeta?.ajuizamento;
        const temData = Boolean((_periodoPrincipal(fonteDados).ajuizamento || '').trim());

        if (temData && meta && meta.status === 'auto_conferir') {
            const flStr = meta.flsLabel || meta.paginaFisica || '?';
            const prefixo = meta.fonte === 'carimbo_pje' ? '✨ Carimbo PJe' : '✨ Assinatura Inicial';
            badge.textContent = `${prefixo} (fl. ${flStr}) — conferir`;
            badge.hidden = false;
        } else {
            badge.hidden = true;
        }
    }

    /* ── Edição em Rascunho Transacional na Etapa 0 ── */

    function registrarInputOficial(chave, valor) {
        const alvo = _alvoOficialEdicao();
        const p0 = _periodoPrincipal(alvo);
        p0[chave] = valor;

        if (chave === 'ajuizamento') {
            _ajuizamentoEditadoNoModal = true;
            alvo.camposMeta.ajuizamento = valor.trim()
                ? { status: 'manual', origem: 'manual', paginaFisica: null, flsLabel: null, fonte: null }
                : null;
            _atualizarBadgeAjuizamento(alvo);
        } else if (alvo.camposMeta[chave]) {
            alvo.camposMeta[chave] = valor.trim() ? { status: 'manual', origem: 'manual' } : null;
        }

        _atualizarDestaquesEtapa0();
    }

    function aplicarIncontroversoNoRascunho(chave) {
        const campo = CAMPOS_CONFRONTO.find(c => c.chave === chave);
        if (!campo) return;
        const analise = _analisarCampo(campo);
        if (analise.status !== 'incontroverso' || !analise.valorIncontroverso) return;

        const alvo = _alvoOficialEdicao();
        _periodoPrincipal(alvo)[chave] = analise.valorIncontroverso;
        alvo.camposMeta[chave] = { status: 'incontroverso', origem: 'confronto_incontroverso' };

        const input = document.getElementById(`input-contrato-${chave}`);
        if (input) input.value = analise.valorIncontroverso;

        _atualizarDestaquesEtapa0();
    }

    /* ── Detecção Automática de Ajuizamento (Blindada contra Race e Sobrescrita) ── */

    async function tentarPreencherAjuizamentoAutomatico(opcoes = {}) {
        const { forcar = false, silencioso = false } = opcoes;
        const pdfDocRef = window.PdfEngine?.getPdfDoc?.() || null;

        if (!pdfDocRef) {
            if (!silencioso && typeof exibirToast === 'function') {
                exibirToast('Carregue um PDF para detectar a data de ajuizamento.', 'aviso');
            }
            return { preenchido: false, motivo: 'sem_pdf' };
        }

        const inputDom = document.getElementById('input-contrato-ajuizamento');
        const temValorAtual = Boolean(
            (_periodoPrincipal(_dados).ajuizamento || '').trim() ||
            (_draftOficial && (_periodoPrincipal(_draftOficial).ajuizamento || '').trim()) ||
            (_modalAberto && inputDom && inputDom.value.trim()) ||
            (_modalAberto && _ajuizamentoEditadoNoModal)
        );
        if (!forcar && temValorAtual) {
            return { preenchido: false, motivo: 'ja_preenchido' };
        }

        const pagInicial = window.PecaContextManager?.obterPaginaPeticaoInicial?.() || null;
        if (!pagInicial) {
            if (!silencioso && typeof exibirToast === 'function') {
                exibirToast('Petição Inicial não localizada no Sumário PJe. Informe manualmente ou marque a Inicial no Alfinete.', 'aviso');
            }
            return { preenchido: false, motivo: 'inicial_nao_encontrada' };
        }

        const seq = ++_autoAjuizamentoSeq;
        const info = await window.PdfEngine.extrairDataAssinaturaPagina?.(pagInicial);

        // Barreira 1: Proteção contra encerramento/troca de processo durante o await
        if (seq !== _autoAjuizamentoSeq || window.PdfEngine?.getPdfDoc?.() !== pdfDocRef) {
            return { preenchido: false, motivo: 'sessao_alterada' };
        }

        if (!info || !info.dataISO) {
            if (!silencioso && typeof exibirToast === 'function') {
                exibirToast(`Data de assinatura eletrônica não encontrada na 1ª página da Inicial (pág. ${pagInicial}).`, 'aviso');
            }
            return { preenchido: false, motivo: 'assinatura_nao_encontrada' };
        }

        // Barreira 2: Proteção contra digitação concorrente na Etapa 0 durante o await
        const inputVivo = document.getElementById('input-contrato-ajuizamento');
        const preenchidoEnquantoLia = Boolean(
            (_periodoPrincipal(_dados).ajuizamento || '').trim() ||
            (_draftOficial && (_periodoPrincipal(_draftOficial).ajuizamento || '').trim()) ||
            (_modalAberto && inputVivo && inputVivo.value.trim()) ||
            (_modalAberto && _ajuizamentoEditadoNoModal)
        );
        if (!forcar && preenchidoEnquantoLia) {
            return { preenchido: false, motivo: 'preenchido_manualmente_durante_leitura' };
        }

        const metaAuto = {
            status: 'auto_conferir',
            origem: 'auto_inicial',
            paginaFisica: info.paginaFisica,
            flsLabel: info.flsLabel,
            fonte: info.fonte
        };

        if (_modalAberto && _draftOficial) {
            // Modal aberto: grava apenas no rascunho para preservar atomicidade do botão "Cancelar"
            _periodoPrincipal(_draftOficial).ajuizamento = info.dataISO;
            _draftOficial.camposMeta.ajuizamento = metaAuto;
            if (inputVivo) inputVivo.value = info.dataISO;
            _atualizarBadgeAjuizamento(_draftOficial);
            _atualizarDestaquesEtapa0();
            if (!silencioso && typeof exibirToast === 'function') {
                exibirToast(`Data detectada (${info.dataBR} — Inicial, fl. ${info.flsLabel}). Clique em "Salvar Parâmetros" para confirmar.`, 'info');
            }
        } else {
            // Background (modal fechado): grava direto no estado oficial para já alimentar UI/backup
            _periodoPrincipal(_dados).ajuizamento = info.dataISO;
            _dados.camposMeta.ajuizamento = metaAuto;
            _atualizarUI();
            if (!silencioso) {
                _notificarPersistencia(
                    `Data de ajuizamento preenchida (${info.dataBR} — Inicial, fl. ${info.flsLabel}; conferir protocolo).`,
                    `Data de ajuizamento preenchida na sessão (${info.dataBR} — Inicial, fl. ${info.flsLabel}; conferir protocolo).`,
                    'info'
                );
            }
        }
        return { preenchido: true, info };
    }

    function irParaPaginaAjuizamento() {
        const fonte = _alvoOficialEdicao();
        const pag = fonte.camposMeta?.ajuizamento?.paginaFisica;
        if (!Number.isInteger(pag) || !window.PdfEngine?.getPdfDoc?.()) return;
        fecharModal({ silencioso: false, restoreFocus: false });
        if (typeof trocarAba === 'function') trocarAba('leitura');
        requestAnimationFrame(() => PdfEngine.goToPage(pag));
    }

    /* ── Retomada Orientada a Estado + Aplicação de Incontroversos ── */

    function _registrarEstadoPausaAoFechar(etapaAoFechar) {
        if (etapaAoFechar === 1 && _autoraPossuiDados()) {
            _confronto.etapaPausada = 2;
            _marcarConfrontoSujo();
        } else if (etapaAoFechar === 2 && _rePossuiPendencia()) {
            _confronto.etapaPausada = 2;
            _marcarConfrontoSujo();
        } else if (etapaAoFechar === 0 || etapaAoFechar === 3) {
            if (_confronto.etapaPausada !== null) {
                _confronto.etapaPausada = null;
                _marcarConfrontoSujo();
            }
        }
    }

    function abrirFluxoConfrontoInteligente() {
        _renderizarEtapa(_resolverEtapaConfrontoIdeal(), true);
    }

    function pausarELerPdf(etapaOrigem = 1) {
        _confronto.etapaPausada = (etapaOrigem === 1 && _autoraPossuiDados())
            ? 2
            : (_rePossuiPendencia() ? 2 : null);
        _marcarConfrontoSujo();
        _flushPersistenciaConfronto();

        const pagContestacao = (etapaOrigem === 1) ? _obterPaginaContestacao() : null;
        fecharModal({ silencioso: true, restoreFocus: false, preservarPausa: true });

        if (pagContestacao && window.PdfEngine?.getPdfDoc?.()) {
            if (typeof trocarAba === 'function') trocarAba('leitura');
            requestAnimationFrame(() => PdfEngine.goToPage(pagContestacao));
            _notificarPersistencia(
                'Dados da Parte Autora salvos. Indo à Contestação — ao reabrir o Contrato, continuará na Parte Ré.',
                'Dados da Parte Autora guardados na sessão (backup automático inativo). Indo à Contestação.',
                'sucesso'
            );
        } else {
            _notificarPersistencia(
                etapaOrigem === 1
                    ? 'Dados da Parte Autora salvos. Ao reabrir o Contrato, você continuará direto na Parte Ré.'
                    : 'Progresso da confrontação salvo. Continue a leitura no PDF.',
                etapaOrigem === 1
                    ? 'Dados guardados na sessão (backup inativo). Ao reabrir o Contrato, continuará na Parte Ré.'
                    : 'Progresso guardado na sessão (backup automático inativo).',
                'info'
            );
        }
    }

    function _comitarCampoDoDiagnostico(chave, valor, meta) {
        _periodoPrincipal(_dados)[chave] = valor;
        _dados.camposMeta[chave] = { ...meta };
        if (_draftOficial) {
            _periodoPrincipal(_draftOficial)[chave] = valor;
            _draftOficial.camposMeta[chave] = { ...meta };
        }
        const inputOficial = document.getElementById(`input-contrato-${chave}`);
        if (inputOficial) inputOficial.value = valor;
    }

    function aplicarCampoAosParametros(chave, fonte = 'auto') {
        const campo = CAMPOS_CONFRONTO.find(c => c.chave === chave);
        if (!campo) return;

        const analise = _analisarCampo(campo);
        let valor = '';
        let meta = { status: 'manual', origem: 'manual' };

        if (fonte === 'autora') {
            valor = (_confronto.autora[chave] || '').trim();
            meta = analise.status === 'presuncao'
                ? { status: 'presuncao_inicial', origem: 'confronto_presuncao' }
                : { status: analise.status === 'incontroverso' ? 'incontroverso' : 'manual', origem: 'confronto_autora' };
        } else if (fonte === 're') {
            valor = (_confronto.re[chave] || '').trim();
            meta = { status: analise.status === 'incontroverso' ? 'incontroverso' : 'manual', origem: 'confronto_re' };
        } else {
            valor = analise.valorIncontroverso || '';
            meta = { status: 'incontroverso', origem: 'confronto_incontroverso' };
        }

        if (!valor) return;

        _comitarCampoDoDiagnostico(chave, valor, meta);
        _confronto.etapaPausada = null;
        _atualizarUI();
        _atualizarDestaquesEtapa0();
        _renderizarResultadoConfronto();

        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        _notificarPersistencia(
            `${campo.rotulo} gravado nos Parâmetros Oficiais do Vínculo.`,
            `${campo.rotulo} aplicado na sessão (ative o backup para gravar em disco).`,
            'sucesso'
        );
    }

    function aplicarTodosIncontroversos() {
        const aplicados = [];
        CAMPOS_CONFRONTO.forEach(campo => {
            const analise = _analisarCampo(campo);
            if (analise.status === 'incontroverso' && analise.valorIncontroverso && !_valorOficialEquivalente(campo, analise.valorIncontroverso, _dados)) {
                _comitarCampoDoDiagnostico(campo.chave, analise.valorIncontroverso, {
                    status: 'incontroverso',
                    origem: 'confronto_incontroverso'
                });
                aplicados.push(campo.rotulo);
            }
        });

        if (aplicados.length === 0) {
            if (typeof exibirToast === 'function') exibirToast('Todos os pontos incontroversos já estão sincronizados.', 'info');
            return;
        }

        _confronto.etapaPausada = null;
        _atualizarUI();
        _atualizarDestaquesEtapa0();
        _renderizarResultadoConfronto();

        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        _notificarPersistencia(
            `Gravados nos Parâmetros Oficiais: ${aplicados.join(', ')}.`,
            `Aplicados na sessão (backup inativo): ${aplicados.join(', ')}.`,
            'sucesso'
        );
    }

    /* ── Contratos Sucessivos / Unicidade (100% no Rascunho _draftOficial) ── */

    function _vincularDelegacaoExtras() {
        if (_delegacaoExtrasVinculada) return;
        const list = document.getElementById('contrato-periodos-extras-list');
        if (!list) return;

        list.addEventListener('input', (e) => {
            const idx = parseInt(e.target.dataset.extraIdx, 10);
            const field = e.target.dataset.extraField;
            const alvo = _alvoOficialEdicao();
            if (!Number.isInteger(idx) || !field || !alvo.periodos[idx]) return;
            alvo.periodos[idx][field] = e.target.value;
            _renderizarRadarPrescricao(alvo);
        });

        list.addEventListener('click', (e) => {
            const btn = e.target.closest('.btn-contrato-remove-periodo');
            if (!btn) return;
            const idx = parseInt(btn.dataset.removeIdx, 10);
            const alvo = _alvoOficialEdicao();
            if (Number.isInteger(idx) && idx >= 1 && idx < alvo.periodos.length) {
                alvo.periodos.splice(idx, 1);
                _renderizarPeriodosExtras(alvo);
                _renderizarRadarPrescricao(alvo);
            }
        });
        _delegacaoExtrasVinculada = true;
    }

    function _renderizarPeriodosExtras(fonteDados = _alvoOficialEdicao()) {
        _vincularDelegacaoExtras();
        const list = document.getElementById('contrato-periodos-extras-list');
        const badge = document.getElementById('badge-periodos-extras-count');
        const chkUnic = document.getElementById('chk-contrato-unicidade');
        const details = document.getElementById('contrato-periodos-extras-details');
        if (!list) return;

        const extras = (fonteDados.periodos || []).slice(1);
        if (chkUnic) chkUnic.checked = Boolean(fonteDados.pedidoUnicidade);
        if (badge) {
            badge.textContent = String(extras.length);
            badge.hidden = extras.length === 0 && !fonteDados.pedidoUnicidade;
        }
        if (details && (extras.length > 0 || fonteDados.pedidoUnicidade)) {
            details.open = true;
        }

        list.innerHTML = extras.map((per, i) => {
            const realIdx = i + 1;
            return `
                <div class="contrato-extra-period-card">
                    <div class="contrato-extra-period-top">
                        <span>${realIdx + 1}º Contrato / Período</span>
                        <button type="button" class="btn-contrato-remove-periodo" data-remove-idx="${realIdx}" aria-label="Remover ${realIdx + 1}º período">✕</button>
                    </div>
                    <div class="contrato-extra-period-dates">
                        <input type="date" class="topic-select" data-extra-idx="${realIdx}" data-extra-field="inicio" value="${_escaparSeguro(per.inicio || '')}" aria-label="Admissão ${realIdx + 1}º período">
                        <input type="date" class="topic-select" data-extra-idx="${realIdx}" data-extra-field="fim" value="${_escaparSeguro(per.fim || '')}" aria-label="Demissão ${realIdx + 1}º período">
                    </div>
                    <input type="text" class="topic-select" data-extra-idx="${realIdx}" data-extra-field="funcao" value="${_escaparSeguro(per.funcao || '')}" placeholder="Função(ões) neste período (opcional)">
                </div>`;
        }).join('');
    }

    function adicionarPeriodoExtra() {
        const alvo = _alvoOficialEdicao();
        alvo.periodos.push({ inicio: '', fim: '', funcao: '' });
        _renderizarPeriodosExtras(alvo);
        _renderizarRadarPrescricao(alvo);
    }

    function togglePedidoUnicidade(ativo) {
        const alvo = _alvoOficialEdicao();
        alvo.pedidoUnicidade = Boolean(ativo);
        _renderizarPeriodosExtras(alvo);
        _renderizarRadarPrescricao(alvo);
    }

    /* ── Diagnóstico (Delegação + Renderização com Envio Individual e em Lote) ── */

    function _vincularDelegacaoDiagnostico() {
        if (_delegacaoDiagnosticoVinculada) return;
        const lista = document.getElementById('confronto-resultado-lista');
        if (!lista) return;

        lista.addEventListener('click', (e) => {
            const btnApply = e.target.closest('.btn-apply-param');
            if (btnApply) {
                const chave = btnApply.dataset.field;
                const fonte = btnApply.dataset.fonte || 'auto';
                if (chave) aplicarCampoAosParametros(chave, fonte);
                return;
            }

            const btn = e.target.closest('.btn-override-status');
            if (!btn) return;
            const chave = btn.dataset.field;
            const novoAjuste = btn.dataset.ajuste;
            if (!chave) return;

            _confronto.ajusteManual[chave] = (novoAjuste === 'auto') ? null : novoAjuste;
            _marcarConfrontoSujo();
            _renderizarResultadoConfronto();
        });
        _delegacaoDiagnosticoVinculada = true;
    }

    function _renderizarResultadoConfronto() {
        _vincularDelegacaoDiagnostico();
        const listaEl = document.getElementById('confronto-resultado-lista');
        const summaryEl = document.getElementById('confronto-summary-pills');
        const subtitleEl = document.getElementById('confronto-defesa-subtitle');
        const batchBar = document.getElementById('confronto-batch-apply-bar');
        const batchText = document.getElementById('confronto-batch-apply-text');
        if (!listaEl || !summaryEl) return;

        const descDefesa = {
            contesta: 'Defesa contesta os termos do vínculo',
            nega_vinculo: 'Defesa nega a relação de emprego (art. 341, III, CPC)',
            revelia: 'Reclamada revel (art. 844 da CLT)'
        };
        if (subtitleEl) subtitleEl.textContent = descDefesa[_confronto.defesa] || descDefesa.contesta;

        const contadores = { incontroverso: 0, controvertido: 0, presuncao: 0, pendente: 0 };
        const icones = { incontroverso: '✔', controvertido: '⚡', presuncao: '◐', pendente: '—' };
        let qtdIncontroversosPendentes = 0;

        const cardsHtml = CAMPOS_CONFRONTO.map(campo => {
            const analise = _analisarCampo(campo);
            contadores[analise.status]++;

            const valAutora = (_confronto.autora[campo.chave] || '').trim();
            const valRe = (_confronto.re[campo.chave] || '').trim();
            const postura = _confronto.posturaRe[campo.chave] || '';
            const ajusteAtual = _confronto.ajusteManual[campo.chave];
            const defesaAtual = _confronto.defesa || 'contesta';

            const autoraFmt = valAutora ? (campo.tipo === 'date' ? _formatarDataBR(valAutora) : valAutora) : null;
            let reFmt = null;
            if (defesaAtual === 'revelia') reFmt = 'Revelia (sem contestação)';
            else if (defesaAtual === 'nega_vinculo') reFmt = 'Nega o vínculo';
            else if (postura === 'silente') reFmt = 'Não impugnou especificamente';
            else if (valRe) reFmt = campo.tipo === 'date' ? _formatarDataBR(valRe) : valRe;

            const txtAutora = autoraFmt
                ? `<span class="confronto-val-text">${_escaparSeguro(autoraFmt)}</span>`
                : '<span class="confronto-val-text is-empty">Não informado</span>';

            const txtRe = reFmt
                ? `<span class="confronto-val-text">${_escaparSeguro(reFmt)}</span>`
                : '<span class="confronto-val-text is-empty">Não informado</span>';

            const alertaAvisoHtml = analise.alertaAvisoPrevio
                ? '<div class="confronto-aviso-pratico">💡 Diferença compatível com projeção do aviso prévio (30 a 90 dias — OJ 82 da SDI-1/TST). Se for apenas projeção, você pode confirmar como Incontroverso abaixo.</div>'
                : '';

            const alertaOficial = _detectarDivergenciaComOficial(campo, analise);
            const alertaOficialHtml = alertaOficial
                ? `<div class="confronto-aviso-pratico">⚠️ ${_escaparSeguro(alertaOficial)}</div>`
                : '';

            const btnAutoHtml = ajusteAtual
                ? `<button type="button" class="btn-override-status" data-field="${campo.chave}" data-ajuste="auto" title="Voltar para a análise automática">↺ Auto</button>`
                : '';

            // Barra de envio para Parâmetros Oficiais (sempre comparada contra _dados comprometidos)
            let applyBarHtml = '';
            const podeUsarRe = Boolean(valRe && defesaAtual === 'contesta');
            const oficialUsaAutora = Boolean(valAutora && _valorOficialEquivalente(campo, valAutora, _dados));
            const oficialUsaRe = Boolean(podeUsarRe && _valorOficialEquivalente(campo, valRe, _dados));

            if (analise.status === 'incontroverso' && analise.valorIncontroverso) {
                if (_valorOficialEquivalente(campo, analise.valorIncontroverso, _dados)) {
                    applyBarHtml = '<div class="confronto-apply-bar"><span class="confronto-applied-pill">✔ Sincronizado nos Parâmetros Oficiais</span></div>';
                } else {
                    qtdIncontroversosPendentes++;
                    const valFmt = campo.tipo === 'date' ? _formatarDataBR(analise.valorIncontroverso) : analise.valorIncontroverso;
                    applyBarHtml = `<div class="confronto-apply-bar"><button type="button" class="btn-apply-param" data-field="${campo.chave}" data-fonte="auto">✔ Aplicar nos Parâmetros (${_escaparSeguro(valFmt)})</button></div>`;
                }
            } else if (analise.status === 'incontroverso' && (valAutora || podeUsarRe)) {
                const acoes = [];
                if (oficialUsaAutora) acoes.push('<span class="confronto-applied-pill">✔ Aplicado (Inicial)</span>');
                else if (valAutora) acoes.push(`<button type="button" class="btn-apply-param" data-field="${campo.chave}" data-fonte="autora">✔ Usar Inicial</button>`);
                if (oficialUsaRe) acoes.push('<span class="confronto-applied-pill">✔ Aplicado (Defesa)</span>');
                else if (podeUsarRe) acoes.push(`<button type="button" class="btn-apply-param btn-apply-param--secondary" data-field="${campo.chave}" data-fonte="re">Usar Defesa</button>`);
                if (acoes.length > 0) applyBarHtml = `<div class="confronto-apply-bar">${acoes.join('')}</div>`;
            } else if (analise.status === 'presuncao' && valAutora) {
                applyBarHtml = oficialUsaAutora
                    ? '<div class="confronto-apply-bar"><span class="confronto-applied-pill">✔ Aplicado nos Parâmetros (Presunção)</span></div>'
                    : `<div class="confronto-apply-bar"><button type="button" class="btn-apply-param btn-apply-param--secondary" data-field="${campo.chave}" data-fonte="autora" title="Envia o valor da Inicial com selo de presunção relativa">Lançar Inicial (Presunção)</button></div>`;
            } else if (analise.status === 'controvertido' && (valAutora || podeUsarRe)) {
                const acoes = [];
                if (oficialUsaAutora) acoes.push('<span class="confronto-applied-pill">✔ Oficial usa Inicial</span>');
                else if (valAutora) acoes.push(`<button type="button" class="btn-apply-param btn-apply-param--secondary" data-field="${campo.chave}" data-fonte="autora">Usar Inicial</button>`);
                if (oficialUsaRe) acoes.push('<span class="confronto-applied-pill">✔ Oficial usa Defesa</span>');
                else if (podeUsarRe) acoes.push(`<button type="button" class="btn-apply-param btn-apply-param--secondary" data-field="${campo.chave}" data-fonte="re">Usar Defesa</button>`);
                if (acoes.length > 0) applyBarHtml = `<div class="confronto-apply-bar">${acoes.join('')}</div>`;
            }

            return `
                <div class="confronto-card confronto-card--${analise.status}">
                    <div class="confronto-card-top">
                        <span class="confronto-field-name">${_escaparSeguro(campo.rotulo)}</span>
                        <span class="confronto-status-tag confronto-status-tag--${analise.status}">
                            <span aria-hidden="true">${icones[analise.status]}</span> ${_escaparSeguro(analise.tag)}
                        </span>
                    </div>
                    <div class="confronto-grid-values">
                        <div class="confronto-val-box">
                            <span class="confronto-val-label confronto-val-label--autora">Parte Autora</span>
                            ${txtAutora}
                        </div>
                        <div class="confronto-val-box">
                            <span class="confronto-val-label confronto-val-label--re">Parte Ré</span>
                            ${txtRe}
                        </div>
                    </div>
                    <div class="confronto-detail-note">${_escaparSeguro(analise.detalhe)}</div>
                    ${alertaAvisoHtml}
                    ${alertaOficialHtml}
                    <div class="confronto-override-bar">
                        <span class="confronto-override-label">${ajusteAtual ? 'Classificação ajustada manualmente:' : 'Confirmar / ajustar classificação:'}</span>
                        <div class="confronto-override-btns">
                            <button type="button" class="btn-override-status ${ajusteAtual === 'incontroverso' ? 'is-active-incontr' : ''}" data-field="${campo.chave}" data-ajuste="incontroverso">✔ Incontroverso</button>
                            <button type="button" class="btn-override-status ${ajusteAtual === 'controvertido' ? 'is-active-contr' : ''}" data-field="${campo.chave}" data-ajuste="controvertido">⚡ Controvertido</button>
                            ${btnAutoHtml}
                        </div>
                    </div>
                    ${applyBarHtml}
                </div>
            `;
        }).join('');

        listaEl.innerHTML = cardsHtml;

        if (batchBar) {
            if (qtdIncontroversosPendentes > 0) {
                if (batchText) {
                    batchText.textContent = qtdIncontroversosPendentes === 1
                        ? '1 ponto incontroverso pronto para envio aos Parâmetros Oficiais.'
                        : `${qtdIncontroversosPendentes} pontos incontroversos prontos para envio aos Parâmetros Oficiais.`;
                }
                batchBar.hidden = false;
            } else {
                batchBar.hidden = true;
            }
        }

        const pills = [];
        if (contadores.incontroverso > 0) pills.push(`<span class="confronto-status-tag confronto-status-tag--incontroverso">✔ ${contadores.incontroverso} Incontroverso${contadores.incontroverso > 1 ? 's' : ''}</span>`);
        if (contadores.controvertido > 0) pills.push(`<span class="confronto-status-tag confronto-status-tag--controvertido">⚡ ${contadores.controvertido} Controvertido${contadores.controvertido > 1 ? 's' : ''}</span>`);
        if (contadores.presuncao > 0)     pills.push(`<span class="confronto-status-tag confronto-status-tag--presuncao">◐ ${contadores.presuncao} Presunção</span>`);
        if (contadores.pendente > 0)      pills.push(`<span class="confronto-status-tag confronto-status-tag--pendente">— ${contadores.pendente} Pendente${contadores.pendente > 1 ? 's' : ''}</span>`);
        summaryEl.innerHTML = pills.join('');
    }

    function _focarPrimeiroCampoDaEtapa(etapa) {
        requestAnimationFrame(() => {
            const pane = document.getElementById(`contrato-step-${etapa}`);
            if (!pane) return;
            const focoAlvo = pane.querySelector('input:not(:disabled), button:not(:disabled)');
            if (focoAlvo) focoAlvo.focus({ preventScroll: true });
        });
    }

    function _renderizarEtapa(etapa, moverFoco = false) {
        _etapaAtual = etapa;
        _resetarBotaoLimpar();

        const modal = document.getElementById('modal-contrato-config');
        const stepper = document.getElementById('contrato-stepper');
        const headerLabel = document.getElementById('contrato-header-label');

        const titulos = {
            0: 'Parâmetros do Vínculo',
            1: 'Confronto — Parte Autora',
            2: 'Confronto — Parte Ré',
            3: 'Diagnóstico de Controvérsia'
        };
        if (headerLabel) headerLabel.textContent = titulos[etapa] || titulos[0];
        if (stepper) stepper.style.display = etapa === 0 ? 'none' : 'flex';
        if (modal) modal.classList.toggle('is-confronto-wide', etapa === 3);

        for (let i = 0; i <= 3; i++) {
            const pane = document.getElementById(`contrato-step-${i}`);
            if (!pane) continue;
            const ativo = i === etapa;
            pane.style.display = ativo ? 'flex' : 'none';
            pane.classList.toggle('is-active', ativo);
        }

        if (stepper) {
            stepper.querySelectorAll('.contrato-step-pill').forEach(btn => {
                const stepNum = parseInt(btn.dataset.step, 10);
                const ativo = stepNum === etapa;
                btn.classList.toggle('is-active', ativo);
                btn.classList.toggle('is-done', stepNum < etapa);
                if (ativo) btn.setAttribute('aria-current', 'step');
                else btn.removeAttribute('aria-current');
            });
        }

        if (etapa === 0) {
            _atualizarCtaEIndicadores();
            _atualizarBadgeAjuizamento();
            _atualizarDestaquesEtapa0();
        }
        if (etapa === 1) _atualizarBotaoPausaEtapa1();
        if (etapa === 2) _sincronizarEtapa2UI();
        if (etapa === 3) {
            if (_confronto.etapaPausada !== null) {
                _confronto.etapaPausada = null;
                _marcarConfrontoSujo();
            }
            _renderizarResultadoConfronto();
        }
        if (moverFoco) _focarPrimeiroCampoDaEtapa(etapa);
    }

    /* ── Ações Públicas de UI ────────────────────────── */

    function abrirModal() {
        _draftOficial = _clonarDadosOficiais(_dados);
        _ajuizamentoEditadoNoModal = false;
        _modalAberto = true;

        const p = _periodoPrincipal(_draftOficial);
        document.getElementById('input-contrato-inicio').value = p.inicio || '';
        document.getElementById('input-contrato-fim').value = p.fim || '';
        document.getElementById('input-contrato-ajuizamento').value = p.ajuizamento || '';
        document.getElementById('input-contrato-funcao').value = p.funcao || '';

        const details = document.getElementById('contrato-periodos-extras-details');
        if (details) details.open = false;

        _hidratarInputsConfronto();
        _renderizarPeriodosExtras(_draftOficial);
        _atualizarCtaEIndicadores();
        _atualizarBadgeAjuizamento(_draftOficial);
        _atualizarDestaquesEtapa0();

        const retomarNaParteRe = _isModoConfrontoHabilitadoUI() && (
            _confronto.etapaPausada === 2 || (_autoraPossuiDados() && _rePossuiPendencia())
        );
        _renderizarEtapa(retomarNaParteRe ? 2 : 0, true);

        if (!p.ajuizamento && window.PdfEngine?.getPdfDoc?.()) {
            tentarPreencherAjuizamentoAutomatico({ silencioso: true });
        }

        const modal = document.getElementById('modal-contrato-config');
        if (modal) modal.style.display = 'flex';

        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'contrato-config',
                backdropEl: '#modal-contrato-backdrop',
                modalEl: modal,
                returnFocusEl: document.getElementById('btn-contrato-trabalho') || undefined,
                onClose: ({ force }) => fecharModal({ silencioso: Boolean(force), restoreFocus: !force })
            });
        } else {
            const bk = document.getElementById('modal-contrato-backdrop');
            if (bk) bk.style.display = 'block';
        }
    }

    function fecharModal(options = {}) {
        const opts = (options && !(options instanceof Event)) ? options : {};
        const silencioso = Boolean(opts.silencioso);
        const restoreFocus = opts.restoreFocus !== undefined ? opts.restoreFocus : true;
        const preservarPausa = Boolean(opts.preservarPausa);

        const etapaAoFechar = _etapaAtual;
        if (!silencioso && !preservarPausa) {
            _registrarEstadoPausaAoFechar(etapaAoFechar);
        }

        // Descarta rascunho da Etapa 0 -> "Cancelar" é 100% atômico e reversível
        _draftOficial = null;
        _modalAberto = false;
        _ajuizamentoEditadoNoModal = false;

        _resetarBotaoLimpar();
        const modal = document.getElementById('modal-contrato-config');
        if (modal) modal.style.display = 'none';
        _renderizarEtapa(0, false);

        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('contrato-config', { restoreFocus });
        } else {
            const bk = document.getElementById('modal-contrato-backdrop');
            if (bk) bk.style.display = 'none';
        }

        document.querySelector('.main-content')?.classList.remove('pdf-foco-ativo');

        if (silencioso) {
            _cancelarPersistenciaPendente();
            _confrontoSujo = false;
        } else {
            _flushPersistenciaConfronto();
        }
    }

    function toggleModoConfronto(ativo) {
        _salvarModoConfrontoUI(!!ativo);
        _atualizarCtaEIndicadores();
        _atualizarDestaquesEtapa0();

        if (!ativo && _etapaAtual !== 0) {
            _renderizarEtapa(0, true);
        }
    }

    function irParaEtapa(etapaDestino) {
        _renderizarEtapa(etapaDestino, true);
    }

    function registrarInputAutora(chave, valor) {
        const valorAnterior = _confronto.autora[chave];
        _confronto.autora[chave] = valor;
        _confronto.ajusteManual[chave] = null;

        if (_confronto.posturaRe[chave] === 'confirma' && _confronto.re[chave] === valorAnterior) {
            _confronto.re[chave] = valor;
        }
        _marcarConfrontoSujo();
    }

    function definirPosturaDefesa(posturaGlobal) {
        _confronto.defesa = posturaGlobal;
        CAMPOS_CONFRONTO.forEach(({ chave }) => { _confronto.ajusteManual[chave] = null; });
        _sincronizarEtapa2UI();
        _marcarConfrontoSujo();
    }

    function definirPosturaCampo(chave, postura) {
        const atual = _confronto.posturaRe[chave];
        const novaPostura = (atual === postura) ? '' : postura;
        _confronto.posturaRe[chave] = novaPostura;
        _confronto.ajusteManual[chave] = null;

        if (novaPostura === 'confirma') {
            _confronto.re[chave] = _confronto.autora[chave] || '';
        } else if (novaPostura === 'silente') {
            _confronto.re[chave] = '';
        }

        _sincronizarEtapa2UI();
        if (novaPostura === 'diverge') {
            const input = document.getElementById(`input-confronto-re-${chave}`);
            if (input) input.focus();
        }
        _marcarConfrontoSujo();
    }

    function registrarInputRe(chave, valor) {
        _confronto.re[chave] = valor;
        _confronto.ajusteManual[chave] = null;

        const limpo = valor.trim();
        if (!limpo) {
            _confronto.posturaRe[chave] = '';
        } else {
            const valAutora = (_confronto.autora[chave] || '').trim();
            _confronto.posturaRe[chave] = (valAutora && limpo === valAutora) ? 'confirma' : 'diverge';
        }

        const input = document.getElementById(`input-confronto-re-${chave}`);
        if (input) input.classList.toggle('is-confirmed-input', _confronto.posturaRe[chave] === 'confirma');

        document.querySelectorAll(`.btn-postura[data-field="${chave}"]`).forEach(btn => {
            btn.classList.toggle('is-selected', btn.dataset.postura === _confronto.posturaRe[chave]);
        });
        _marcarConfrontoSujo();
    }

    function limparConfronto(btnEl) {
        const alvo = btnEl || document.getElementById('btn-confronto-limpar');
        if (alvo && alvo.dataset.confirming !== 'true') {
            alvo.dataset.confirming = 'true';
            alvo.textContent = 'Confirmar limpeza?';
            alvo.classList.add('is-confirming');
            clearTimeout(_limparConfirmTimer);
            _limparConfirmTimer = setTimeout(_resetarBotaoLimpar, 3500);
            return;
        }

        _resetarBotaoLimpar();
        _confronto = _criarEstadoConfrontoVazio();
        _hidratarInputsConfronto();
        _atualizarCtaEIndicadores();
        _atualizarDestaquesEtapa0();
        _renderizarResultadoConfronto();
        _marcarConfrontoSujo();
        if (typeof exibirToast === 'function') exibirToast('Dados da confrontação limpos.', 'info');
    }

    function salvar() {
        const fonte = _draftOficial || _clonarDadosOficiais(_dados);
        const p0 = _periodoPrincipal(fonte);
        p0.inicio = document.getElementById('input-contrato-inicio').value;
        p0.fim = document.getElementById('input-contrato-fim').value;
        p0.ajuizamento = document.getElementById('input-contrato-ajuizamento').value;
        p0.funcao = document.getElementById('input-contrato-funcao').value.trim();

        // Remove vínculos extras completamente vazios antes de commitar
        const extrasValidos = fonte.periodos.slice(1)
            .map(x => ({ inicio: x.inicio || '', fim: x.fim || '', funcao: (x.funcao || '').trim() }))
            .filter(x => x.inicio || x.fim || x.funcao);
        fonte.periodos = [p0, ...extrasValidos];

        if (!p0.ajuizamento) fonte.camposMeta.ajuizamento = null;

        _dados = _clonarDadosOficiais(fonte);
        _confronto.etapaPausada = null;

        _atualizarUI();
        fecharModal({ silencioso: true, preservarPausa: true });

        if (typeof salvarBackupAutomatico === 'function') salvarBackupAutomatico();
        _notificarPersistencia(
            'Parâmetros contratuais salvos com sucesso.',
            'Parâmetros guardados na sessão (ative o backup para gravar em disco).',
            'sucesso'
        );
    }

    function _atualizarUI() {
        const btn = document.getElementById('btn-contrato-trabalho');
        const txt = document.getElementById('contrato-status-text');
        if (!btn || !txt) return;

        const p = _periodoPrincipal(_dados);
        const extras = _dados.periodos.slice(1);
        const possuiDados = Boolean(p.inicio || p.fim || p.ajuizamento || p.funcao || extras.length > 0);
        const presc = _avaliarPrescricaoCompleta(_dados);

        btn.classList.toggle('has-data', possuiDados);
        txt.textContent = possuiDados ? 'Dados Salvos' : 'Contrato';
        btn.classList.toggle('alerta-prescricao', presc.temAlgumRiscoBienal);

        if (possuiDados) {
            const linhas = [
                'Parâmetros Atuais:',
                `Admissão: ${_formatarDataBR(p.inicio) || 'Não inf.'}`,
                `Demissão: ${_formatarDataBR(p.fim) || 'Não inf.'}`,
                `Ajuizamento: ${_formatarDataBR(p.ajuizamento) || 'Não inf.'}`,
                `Função: ${p.funcao || 'Não inf.'}`
            ];
            if (extras.length > 0) linhas.push(`Vínculos extras: ${extras.length}${_dados.pedidoUnicidade ? ' (pedido de unicidade)' : ''}`);
            if (presc.quinquenal) linhas.push(`Marco quinquenal est.: ${_formatarDataBR(presc.quinquenal.marcoISO)}`);
            if (presc.temAlgumRiscoBienal) {
                linhas.push('', _dados.pedidoUnicidade
                    ? '⚠ Possível prescrição bienal em vínculo anterior caso a unicidade seja rejeitada (Súmula 156/TST).'
                    : '⚠ Possível prescrição bienal — verificar projeção do aviso prévio (OJ 83 SDI-1/TST) e Lei 14.010/2020.');
            }
            btn.title = linhas.join('\n');
        } else {
            btn.title = 'Adicionar Parâmetros do Contrato';
        }
    }

    /* ── Serialização Completa v2 (100% Retrocompatível com Backups v1) ── */

    function getDados() {
        const p = _periodoPrincipal(_dados);
        const extras = _dados.periodos.slice(1).map(x => ({
            inicio: x.inicio || '',
            fim: x.fim || '',
            funcao: x.funcao || ''
        }));

        const out = {
            v: 2,
            inicio: p.inicio || '',
            fim: p.fim || '',
            ajuizamento: p.ajuizamento || '',
            funcao: p.funcao || ''
        };
        if (extras.length > 0) out.periodosExtras = extras;
        if (_dados.pedidoUnicidade) out.pedidoUnicidade = true;

        const metaAtiva = {};
        ['inicio', 'fim', 'funcao', 'ajuizamento'].forEach(k => {
            if (_dados.camposMeta[k]) metaAtiva[k] = { ..._dados.camposMeta[k] };
        });
        if (Object.keys(metaAtiva).length > 0) out.camposMeta = metaAtiva;

        return out;
    }

    function setDados(dadosSalvos) {
        _autoAjuizamentoSeq += 1; // Invalida qualquer leitura assíncrona em voo do processo anterior
        _draftOficial = null;

        if (!dadosSalvos || typeof dadosSalvos !== 'object') {
            _dados = _criarEstadoOficialVazio();
            _atualizarUI();
            _atualizarBadgeAjuizamento(_dados);
            return;
        }

        const p0 = {
            inicio: dadosSalvos.inicio || '',
            fim: dadosSalvos.fim || '',
            ajuizamento: dadosSalvos.ajuizamento || '',
            funcao: dadosSalvos.funcao || ''
        };
        const extras = Array.isArray(dadosSalvos.periodosExtras)
            ? dadosSalvos.periodosExtras
                .filter(x => x && typeof x === 'object' && (x.inicio || x.fim || x.funcao))
                .map(x => ({ inicio: x.inicio || '', fim: x.fim || '', funcao: x.funcao || '' }))
            : [];

        const metaIn = (dadosSalvos.camposMeta && typeof dadosSalvos.camposMeta === 'object')
            ? dadosSalvos.camposMeta
            : {};

        _dados = {
            v: 2,
            periodos: [p0, ...extras],
            pedidoUnicidade: Boolean(dadosSalvos.pedidoUnicidade),
            camposMeta: {
                inicio:      metaIn.inicio      ? { ...metaIn.inicio }      : null,
                fim:         metaIn.fim         ? { ...metaIn.fim }         : null,
                funcao:      metaIn.funcao      ? { ...metaIn.funcao }      : null,
                ajuizamento: metaIn.ajuizamento ? { ...metaIn.ajuizamento } : null
            }
        };
        _atualizarUI();
        _atualizarBadgeAjuizamento(_dados);
    }

    function getConfronto() {
        return {
            v: 2,
            defesa:       _confronto.defesa,
            autora:       { ..._confronto.autora },
            re:           { ..._confronto.re },
            posturaRe:    { ..._confronto.posturaRe },
            ajusteManual: { ..._confronto.ajusteManual },
            etapaPausada: _confronto.etapaPausada === 2 ? 2 : null
        };
    }

    function setConfronto(dadosSalvos) {
        _cancelarPersistenciaPendente();
        _confrontoSujo = false;
        if (!dadosSalvos || typeof dadosSalvos !== 'object') {
            _confronto = _criarEstadoConfrontoVazio();
        } else {
            const base = _criarEstadoConfrontoVazio();
            _confronto = {
                v: 2,
                defesa:       ['contesta', 'nega_vinculo', 'revelia'].includes(dadosSalvos.defesa) ? dadosSalvos.defesa : 'contesta',
                autora:       { ...base.autora,       ...(dadosSalvos.autora || {}) },
                re:           { ...base.re,           ...(dadosSalvos.re || {}) },
                posturaRe:    { ...base.posturaRe,    ...(dadosSalvos.posturaRe || {}) },
                ajusteManual: { ...base.ajusteManual, ...(dadosSalvos.ajusteManual || {}) },
                etapaPausada: dadosSalvos.etapaPausada === 2 ? 2 : null
            };
        }
        _hidratarInputsConfronto();
        _atualizarCtaEIndicadores();
        _atualizarDestaquesEtapa0();
    }

    /* ── API Pública ─────────────────────────────────── */
    return {
        abrirModal,
        fecharModal,
        salvar,
        toggleModoConfronto,
        irParaEtapa,
        abrirFluxoConfrontoInteligente,
        pausarELerPdf,
        registrarInputOficial,
        aplicarIncontroversoNoRascunho,
        aplicarCampoAosParametros,
        aplicarTodosIncontroversos,
        tentarPreencherAjuizamentoAutomatico,
        irParaPaginaAjuizamento,
        adicionarPeriodoExtra,
        togglePedidoUnicidade,
        registrarInputAutora,
        definirPosturaDefesa,
        definirPosturaCampo,
        registrarInputRe,
        limparConfronto,
        getDados,
        setDados,
        getConfronto,
        setConfronto,
        avaliarPrescricao: () => _avaliarPrescricaoCompleta(_dados)
    };
})();
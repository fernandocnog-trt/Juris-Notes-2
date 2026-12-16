/* ================================================
   ed_document-views.js
   Gerenciador da Visão Estruturada e Visão de Minuta (Painel ED)
   ================================================ */

/* ================================================
   VISÃO ESTRUTURADA (OUTLINE MODE - ED)
   ================================================ */
window.OutlineViewManager = (function() {
    'use strict';

    function abrir() {
        const activeId = TopicsManager.getActiveTabId();
        if (!activeId) {
            exibirToast('Selecione um tópico primeiro.', 'aviso');
            return;
        }

        const topico = topicos.find(t => t.id === activeId);
        if (!topico) return;

        const contentEl = document.getElementById('outline-view-content');
        if (contentEl) {
            contentEl.innerHTML = _construirHTML(topico);
        }

        const modal = document.getElementById('outline-view-modal');
        if (modal) modal.style.display = 'flex';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'outline-view',
                backdropEl: '#outline-view-backdrop',
                modalEl: modal,
                displayMode: 'class',
                visibleClass: 'is-visible',
                initialFocus: '#outline-view-modal .doc-modal__close-btn',
                onClose: (ctx) => fechar(ctx)
            });
        } else {
            const backdrop = document.getElementById('outline-view-backdrop');
            if (backdrop) backdrop.classList.add('is-visible');
        }
    }

    function fechar(ctx = {}) {
        const modal = document.getElementById('outline-view-modal');
        if (modal) modal.style.display = 'none';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('outline-view', { restoreFocus: !ctx?.force });
        } else {
            const backdrop = document.getElementById('outline-view-backdrop');
            if (backdrop) backdrop.classList.remove('is-visible');
        }
    }

    function _render(texto) {
        return TopicsManager.renderizarMarkdownSeguro(TopicsManager.escaparHTML(texto || ''));
    }

    function _obterRotuloIntencao(intencao) {
        const mapa = {
            'comando': 'Comando IA', 'texto': 'Texto Fixo', 'premissa': 'Premissa',
            'fundamentacao': 'Lei Seca', 'refutacao': 'Refutação', 
            'preliminar': 'Prejudicial', 'veredito': 'Veredito',
            'jurisprudencia': 'Jurisprudência', 'degravacao': 'Degravação'
        };
        return mapa[intencao] || 'Diretriz';
    }

    function _processarSubNos(subAnotacoes, margemLeft = '28px') {
        if (!subAnotacoes || subAnotacoes.length === 0) return '';
        let html = '';
        subAnotacoes.forEach(sub => {
            if (sub.intencao === 'nota') return; // Segurança LGPD: Expurga notas internas
            const intencaoKey = sub.intencao || 'premissa';
            const rotulo = _obterRotuloIntencao(intencaoKey);
            html += `
            <div class="outline-sub-item" style="margin-left: ${margemLeft};">
                <span class="outline-intent-chip intent-${intencaoKey}">${rotulo}</span>
                <span class="outline-content-text">${_render(sub.texto)}</span>
            </div>`;
        });
        return html;
    }

    function _gerarBlocoConteudo(item) {
        if (item.tipo === 'imagem') return `<img src="${item.conteudo}" class="outline-img-preview" alt="Prova Visual">`;
        if (item.tipo === 'audio') {
            try {
                const ad = JSON.parse(item.conteudo);
                const role = TopicsManager.escaparHTML(ad.role || ad.oradorStr || 'Orador Desconhecido');
                const safeFormatTime = (sec) => window.AudioManager?.formatTime ? window.AudioManager.formatTime(sec) : `${Math.floor(sec/60)}' ${Math.floor(sec%60)}''`;
                const tempoStr = `${safeFormatTime(ad.inicio)} a ${safeFormatTime(ad.fim)}`;
                const transcricao = ad.transcricao 
                    ? `<strong>Degravação:</strong> "${_render(ad.transcricao).replace(/\n/g, '<br>')}"` 
                    : '<em>Sem degravação cadastrada.</em>';
                return `<div class="outline-audio-box"><div>🎙️ <strong>Oitiva de Audiência:</strong> ${role} (⏱️ ${tempoStr})</div><div style="margin-top:4px;">${transcricao}</div></div>`;
            } catch (e) {
                return `<div class="outline-audio-box" style="color:#d32f2f;">Erro na leitura do áudio.</div>`;
            }
        }
        return `<div class="outline-content-text" style="font-style: italic; font-size: 0.92rem; color: #334155;">"${_render(item.conteudo)}"</div>`;
    }

    function _construirHTML(topico) {
        let html = `
        <div style="margin-bottom: 20px;">
            <div class="outline-title" style="margin-bottom: 4px;">Vício: ${TopicsManager.escaparHTML(topico.nome)}</div>
            <p style="font-size: 0.8rem; color: #64748b;">Visão linear compilada para estruturação de minutas e prompts de IA.</p>
        </div>`;

        if (topico.alegacoes || topico.fundamentos || topico.veredito) {
            html += `<div class="outline-section-block" id="sec-preambulo">
                <div class="outline-h2-bar no-copy">
                    <span class="outline-h2-title">📋 Relatório e Posições do Processo</span>
                    <button class="btn-copy-section no-copy" onclick="OutlineViewManager.copiarTrechoElemento('sec-preambulo')">📋 Copiar Seção</button>
                </div><div class="outline-section-body">`;
            if (topico.alegacoes) html += `<div style="margin-bottom: 12px;"><div style="font-size: 0.75rem; font-weight: 800; text-transform: uppercase; color: #f57c00; margin-bottom: 2px;">Vício Alegado (Escopo)</div><div class="outline-content-text">${_render(topico.alegacoes)}</div></div>`;
            if (topico.fundamentos) html += `<div style="margin-bottom: 12px;"><div style="font-size: 0.75rem; font-weight: 800; text-transform: uppercase; color: #3949ab; margin-bottom: 2px;">Decisão Embargada (Alvo)</div><div class="outline-content-text">${_render(topico.fundamentos)}</div></div>`;
            if (topico.veredito) html += `<div><div style="font-size: 0.75rem; font-weight: 800; text-transform: uppercase; color: #e65100; margin-bottom: 2px;">Veredito Pretendido / Conclusão</div><div class="outline-content-text">${_render(topico.veredito)}</div></div>`;
            html += `</div></div>`;
        }

        if (topico.diretrizesGlobais && topico.diretrizesGlobais.length > 0) {
            const dirVisiveis = topico.diretrizesGlobais.filter(d => d.intencao !== 'nota');
            if (dirVisiveis.length > 0) {
                html += `<div class="outline-section-block" id="sec-globais">
                    <div class="outline-h2-bar no-copy">
                        <span class="outline-h2-title">🌐 Diretrizes Globais</span>
                        <button class="btn-copy-section no-copy" onclick="OutlineViewManager.copiarTrechoElemento('sec-globais')">📋 Copiar Seção</button>
                    </div><div class="outline-section-body">`;
                dirVisiveis.forEach(dir => {
                    const intencaoKey = dir.intencao || 'premissa';
                    html += `<div class="outline-sub-item" style="margin-left:0; margin-bottom:8px;"><span class="outline-intent-chip intent-${intencaoKey}">${_obterRotuloIntencao(intencaoKey)}</span><span class="outline-content-text">${_render(dir.texto)}</span></div>`;
                });
                html += `</div></div>`;
            }
        }

        const vicioAtual = topico.vicio || 'Omissão';
        if (topico.diretrizesPorVicio && topico.diretrizesPorVicio[vicioAtual]) {
            const dirVicioVisiveis = topico.diretrizesPorVicio[vicioAtual].filter(d => d.intencao !== 'nota');
            if (dirVicioVisiveis.length > 0) {
                html += `<div class="outline-section-block" id="sec-vicio">
                    <div class="outline-h2-bar no-copy">
                        <span class="outline-h2-title" style="color:#a3008a;">⚖️ Diretrizes do Vício: ${TopicsManager.escaparHTML(vicioAtual)}</span>
                        <button class="btn-copy-section no-copy" onclick="OutlineViewManager.copiarTrechoElemento('sec-vicio')">📋 Copiar Seção</button>
                    </div><div class="outline-section-body">`;
                dirVicioVisiveis.forEach(dir => {
                    const intencaoKey = dir.intencao || 'premissa';
                    html += `<div class="outline-sub-item" style="margin-left:0; margin-bottom:8px;"><span class="outline-intent-chip intent-${intencaoKey}">${_obterRotuloIntencao(intencaoKey)}</span><span class="outline-content-text">${_render(dir.texto)}</span></div>`;
                });
                html += `</div></div>`;
            }
        }

        html += `<div class="outline-section-block" id="sec-matriz">
            <div class="outline-h2-bar no-copy">
                <span class="outline-h2-title">📑 Matriz Probatória e Análises</span>
                <button class="btn-copy-section no-copy" onclick="OutlineViewManager.copiarTrechoElemento('sec-matriz')">📋 Copiar Seção</button>
            </div><div class="outline-section-body">`;

        if (topico.anotacoes.length === 0) {
            html += `<p style="color: #94a3b8; font-style: italic; font-size: 0.85rem;">Nenhuma prova cadastrada.</p>`;
        }

        let ultimaTese = null;
        const tesesDiretrizesEmitidas = new Set();

        topico.anotacoes.forEach(an => {
            if (an && an.tipo && an.tipo.startsWith('checkpoint')) return;
            const teseAtual = window.ThesisGuard
                ? ThesisGuard.obterChaveTese(an)
                : ((an.tese && an.tese.trim() !== '') ? an.tese.trim() : 'Tese Não Nomeada');
            if (teseAtual !== ultimaTese) {
                html += `<div style="margin-top: 20px; margin-bottom: 10px; padding-bottom: 4px; border-bottom: 1px dashed #cbd5e1;">
                    <span style="font-weight: 800; color: #6a1b9a; font-size: 0.95rem;">📑 Grupo: ${TopicsManager.escaparHTML(teseAtual)}</span>
                </div>`;
                if (!tesesDiretrizesEmitidas.has(teseAtual) && topico.diretrizesPorTese && topico.diretrizesPorTese[teseAtual]) {
                    tesesDiretrizesEmitidas.add(teseAtual);
                    const dirTeseVisiveis = topico.diretrizesPorTese[teseAtual].filter(d => d.intencao !== 'nota');
                    dirTeseVisiveis.forEach(dir => {
                        const intencaoKey = dir.intencao || 'premissa';
                        const rotulo = _obterRotuloIntencao(intencaoKey);
                        html += `
                        <div class="outline-sub-item" style="margin-left: 12px; margin-bottom: 6px;">
                            <span class="outline-intent-chip intent-${intencaoKey}">${rotulo}</span>
                            <span class="outline-content-text">${_render(dir.texto)}</span>
                        </div>`;
                    });
                }
                ultimaTese = teseAtual;
            }

            const docSeguro = TopicsManager.escaparHTML(an.documento || an.polo || 'Documento');
            const refMeta = an.pagina ? ` (fl. ${TopicsManager.escaparHTML(String(an.pagina))})` : '';

            html += `
            <div class="outline-card">
                <div style="margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center;">
                    <span class="outline-meta-tag">${docSeguro}</span>
                    <span style="font-size: 0.78rem; color: #64748b; font-weight: 600;">${refMeta}</span>
                </div>
                ${_gerarBlocoConteudo(an)}
                ${an.comentario ? `<div style="margin-top: 6px; font-size: 0.82rem; color: #475569;"><strong>Obs:</strong> ${_render(an.comentario)}</div>` : ''}
            </div>`;

            html += _processarSubNos(an.subAnotacoes, '24px');

            if (an.itensCorrelacionados && an.itensCorrelacionados.length > 0) {
                an.itensCorrelacionados.forEach(corr => {
                    const cDocSeguro = TopicsManager.escaparHTML(corr.documento || corr.polo || 'Documento');
                    const cRefMeta = corr.pagina ? ` (fl. ${TopicsManager.escaparHTML(String(corr.pagina))})` : '';

                    html += `
                    <div class="outline-card correlacionado">
                        <div style="margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center;">
                            <span class="outline-meta-tag" style="background: #e2e8f0;">${cDocSeguro}</span>
                            <span style="font-size: 0.78rem; color: #64748b; font-weight: 600;">${cRefMeta}</span>
                        </div>
                        ${_gerarBlocoConteudo(corr)}
                        ${corr.comentario ? `<div style="margin-top: 6px; font-size: 0.82rem; color: #475569;"><strong>Obs:</strong> ${_render(corr.comentario)}</div>` : ''}
                    </div>`;

                    html += _processarSubNos(corr.subAnotacoes, '40px');
                });
            }
        });

        html += `</div></div>`;
        return html;
    }

    async function copiarTudo() {
        const contentEl = document.getElementById('outline-view-content');
        if (!contentEl) return;

        const clone = contentEl.cloneNode(true);
        clone.querySelectorAll('.no-copy, .btn-copy-section').forEach(el => el.remove());

        try {
            const clipboardItem = new ClipboardItem({
                'text/plain': new Blob([clone.innerText.trim()], { type: 'text/plain' }),
                'text/html': new Blob([clone.innerHTML], { type: 'text/html' })
            });
            await navigator.clipboard.write([clipboardItem]);
            exibirToast('Documento completo copiado para o Word/PJe (sem controles visuais)!', 'sucesso');
        } catch (err) {
            navigator.clipboard.writeText(clone.innerText.trim()).then(() => {
                exibirToast('Texto simples copiado com sucesso.', 'info');
            });
        }
    }

    function copiarComoMarkdown() {
        if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
            return;
        }
        if (!window.ExportManager || typeof window.ExportManager.obterDadosDoTopicoAtivo !== 'function') {
            exibirToast('Módulo de exportação indisponível.', 'erro');
            return;
        }

        const dados = window.ExportManager.obterDadosDoTopicoAtivo({
            modo: 'minuta',
            incluirNomesImagens: false,
            permitirSemAnotacoes: true
        });

        if (!dados || !dados.markdown) {
            exibirToast('O tópico está vazio ou sem dados para exportar.', 'aviso');
            return;
        }

        const activeId = TopicsManager.getActiveTabId();
        const topico = topicos.find(t => t.id === activeId);
        let payload = dados.markdown;

        if (typeof window.ExportManager.gerarLembreteFinalHierarquia === 'function') {
            payload += window.ExportManager.gerarLembreteFinalHierarquia(topico);
        }

        if (window.QuickRedactManager && typeof window.QuickRedactManager.sanitizarString === 'function') {
            payload = window.QuickRedactManager.sanitizarString(payload);
        } else if (window.RedactionManager && typeof window.RedactionManager.sanitizarTextoGlobal === 'function') {
            payload = window.RedactionManager.sanitizarTextoGlobal(payload);
        }

        navigator.clipboard.writeText(payload.trim()).then(() => {
            exibirToast('Estrutura Markdown copiada para IA (com hierarquia epistemológica e LGPD)!', 'sucesso');
        });
    }

    function copiarTrechoElemento(idElemento) {
        const el = document.getElementById(idElemento);
        if (!el) return;
        const clone = el.cloneNode(true);
        clone.querySelectorAll('.no-copy, .btn-copy-section').forEach(b => b.remove());
        navigator.clipboard.writeText(clone.innerText.trim()).then(() => exibirToast('Seção copiada sem controles visuais!', 'sucesso'));
    }

    return { abrir, fechar, copiarTudo, copiarComoMarkdown, copiarTrechoElemento };
})();


/* ================================================
   VISÃO DE MINUTA (LEITURA FLUIDA - ED)
   ================================================ */
window.MinutaViewManager = (function() {
    'use strict';

    const INTENCOES_PERMITIDAS = [
        'comando', 'texto', 'premissa', 'preliminar',
        'refutacao', 'jurisprudencia', 'degravacao', 'fundamentacao', 'veredito'
    ];

    function abrir() {
        const activeId = TopicsManager.getActiveTabId();
        if (!activeId) {
            exibirToast('Selecione um tópico primeiro.', 'aviso');
            return;
        }

        const topico = topicos.find(t => t.id === activeId);
        if (!topico) return;

        const contentEl = document.getElementById('minuta-view-content');
        if (contentEl) contentEl.innerHTML = _construirHTML(topico);

        const modal = document.getElementById('minuta-view-modal');
        if (modal) modal.style.display = 'flex';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.open({
                id: 'minuta-view',
                backdropEl: '#minuta-view-backdrop',
                modalEl: modal,
                displayMode: 'class',
                visibleClass: 'is-visible',
                initialFocus: '#minuta-view-modal .doc-modal__close-btn',
                onClose: (ctx) => fechar(ctx)
            });
        } else {
            const backdrop = document.getElementById('minuta-view-backdrop');
            if (backdrop) backdrop.classList.add('is-visible');
        }
    }

    function fechar(ctx = {}) {
        const modal = document.getElementById('minuta-view-modal');
        if (modal) modal.style.display = 'none';
        const contentEl = document.getElementById('minuta-view-content');
        if (contentEl) contentEl.innerHTML = '';
        if (window.JurisBackdrop) {
            window.JurisBackdrop.close('minuta-view', { restoreFocus: !ctx?.force });
        } else {
            const backdrop = document.getElementById('minuta-view-backdrop');
            if (backdrop) backdrop.classList.remove('is-visible');
        }
    }

    function _render(texto) {
        return TopicsManager.renderizarMarkdownSeguro(TopicsManager.escaparHTML(texto || ''));
    }

    function _processarNo(noItem) {
        const intencao = noItem.intencao || 'premissa';
        if (!INTENCOES_PERMITIDAS.includes(intencao)) return '';

        const textoHTML = _render(noItem.texto);
        
        if (intencao === 'comando') return `<div class="minuta-comando-card">${textoHTML}</div>`;
        if (intencao === 'jurisprudencia') return `<div class="minuta-juris-block">${textoHTML}</div>`;
        if (intencao === 'degravacao') return `<div class="minuta-audio-block">"${textoHTML}"</div>`;
        if (intencao === 'fundamentacao') return `<div class="minuta-lei-block">${textoHTML}</div>`;
        
        return `<div class="minuta-text-block">${textoHTML}</div>`;
    }

    function _construirHTML(topico) {
        let html = `
        <div style="margin-bottom: 24px;">
            <div class="doc-modal__topic-title">Vício: ${TopicsManager.escaparHTML(topico.nome)}</div>
            <p class="doc-modal__topic-subtitle">Pré-visualização da extração linear da minuta.</p>
        </div>`;
        let nodesEncontrados = false;

        if (topico.diretrizesGlobais?.length > 0) {
            topico.diretrizesGlobais.forEach(dir => {
                const nodeHtml = _processarNo(dir);
                if(nodeHtml) { html += nodeHtml; nodesEncontrados = true; }
            });
        }

        let ultimaTese = null;
        const viciosDiretrizesEmitidos = new Set();
        const tesesDiretrizesEmitidas = new Set();

        topico.anotacoes.forEach(an => {
            if (an && an.tipo && an.tipo.startsWith('checkpoint')) return;
            const teseAtual = window.ThesisGuard
                ? ThesisGuard.obterChaveTese(an)
                : ((an.tese && an.tese.trim() !== '') ? an.tese.trim() : 'Tese Não Nomeada');
            const vicioRaw = an.vicio || topico.vicio || 'omissao';
            
            if (teseAtual !== ultimaTese) {
                if (!viciosDiretrizesEmitidos.has(vicioRaw)) {
                    viciosDiretrizesEmitidos.add(vicioRaw);
                    topico.diretrizesPorVicio?.[vicioRaw]?.forEach(dir => {
                        const nodeHtml = _processarNo(dir);
                        if(nodeHtml) { html += nodeHtml; nodesEncontrados = true; }
                    });
                }
                if (!tesesDiretrizesEmitidas.has(teseAtual)) {
                    tesesDiretrizesEmitidas.add(teseAtual);
                    topico.diretrizesPorTese?.[teseAtual]?.forEach(dir => {
                        const nodeHtml = _processarNo(dir);
                        if(nodeHtml) { html += nodeHtml; nodesEncontrados = true; }
                    });
                }
                ultimaTese = teseAtual;
            }

            an.subAnotacoes?.forEach(sub => {
                const nodeHtml = _processarNo(sub);
                if(nodeHtml) { html += nodeHtml; nodesEncontrados = true; }
            });

            an.itensCorrelacionados?.forEach(corr => {
                corr.subAnotacoes?.forEach(sub => {
                    const nodeHtml = _processarNo(sub);
                    if(nodeHtml) { html += nodeHtml; nodesEncontrados = true; }
                });
            });
        });

        if (!nodesEncontrados) {
            html += `<p style="color: #94a3b8; font-style: italic;">Nenhum nó de ideia elegível para a minuta foi encontrado neste tópico.</p>`;
        }

        return html;
    }

    async function copiarTexto() {
        const contentEl = document.getElementById('minuta-view-content');
        if (!contentEl) return;
        
        const clone = contentEl.cloneNode(true);
        clone.querySelector('h2')?.remove();

        const plainText = clone.innerText.trim();
        const htmlText = clone.innerHTML;

        try {
            const clipboardItem = new ClipboardItem({
                'text/plain': new Blob([plainText], { type: 'text/plain' }),
                'text/html': new Blob([htmlText], { type: 'text/html' })
            });
            await navigator.clipboard.write([clipboardItem]);
            exibirToast('Texto copiado com formatação preservada!', 'sucesso');
        } catch (err) {
            const textArea = document.createElement("div");
            textArea.contentEditable = true;
            textArea.innerHTML = htmlText;
            textArea.style.position = "fixed";
            textArea.style.opacity = "0";
            document.body.appendChild(textArea);
            
            const range = document.createRange();
            range.selectNodeContents(textArea);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            
            document.execCommand("copy");
            document.body.removeChild(textArea);
            exibirToast('Texto copiado (Modo Legado).', 'info');
        }
    }

    function copiarComoMarkdown() {
        if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
            return;
        }
        const activeId = TopicsManager.getActiveTabId();
        const topicoOriginal = topicos.find(t => t.id === activeId);
        if (!topicoOriginal) return;

        const topico = window.RedactionManager?.sanitizarTopicoParaExportacao
            ? window.RedactionManager.sanitizarTopicoParaExportacao(topicoOriginal)
            : topicoOriginal;

        let md = `# Vício: ${topico.nome}\n\n`;

        if (window.ExportManager && typeof window.ExportManager.gerarLegendaRegimesRedacionais === 'function') {
            md += window.ExportManager.gerarLegendaRegimesRedacionais({ modo: 'somente_nos', auditoria: false }) + '\n';
        }

        let nodesEncontrados = false;

        function _processarNoMd(noItem, refContexto = '') {
            if (!noItem) return '';
            const intencao = noItem.intencao || 'premissa';
            if (!INTENCOES_PERMITIDAS.includes(intencao)) return '';

            const textoSeguro = String(noItem.texto || '').trim();
            if (!textoSeguro) return '';

            nodesEncontrados = true;

            if (window.ExportManager && typeof window.ExportManager.formatarNoEditorialMarkdown === 'function') {
                return window.ExportManager.formatarNoEditorialMarkdown(noItem, refContexto) + '\n\n';
            }

            const sufixo = refContexto ? ` | Origem: ${refContexto}` : '';
            return `- **[${intencao.toUpperCase()}${sufixo}]**\n${textoSeguro}\n\n`;
        }

        if (topico.diretrizesGlobais?.length > 0) {
            topico.diretrizesGlobais.forEach(dir => { md += _processarNoMd(dir, 'Diretriz Global'); });
        }

        let ultimaTese = null;
        const viciosDiretrizesEmitidos = new Set();
        const tesesDiretrizesEmitidas = new Set();
        let numVisual = 1;

        (topico.anotacoes || []).forEach(an => {
            if (an && an.tipo && an.tipo.startsWith('checkpoint')) return;

            const teseAtual = window.ThesisGuard
                ? ThesisGuard.obterChaveTese(an)
                : ((an.tese && an.tese.trim() !== '') ? an.tese.trim() : 'Tese Não Nomeada');
            const vicioRaw = an.vicio || topico.vicio || 'omissao';

            if (teseAtual !== ultimaTese) {
                if (!viciosDiretrizesEmitidos.has(vicioRaw)) {
                    viciosDiretrizesEmitidos.add(vicioRaw);
                    topico.diretrizesPorVicio?.[vicioRaw]?.forEach(dir => {
                        md += _processarNoMd(dir, `Vício: ${vicioRaw}`);
                    });
                }
                if (!tesesDiretrizesEmitidas.has(teseAtual)) {
                    tesesDiretrizesEmitidas.add(teseAtual);
                    topico.diretrizesPorTese?.[teseAtual]?.forEach(dir => {
                        md += _processarNoMd(dir, `Tese: ${teseAtual}`);
                    });
                }
                ultimaTese = teseAtual;
            }

            const nAtual = numVisual++;
            const docMestre = (an.documento || an.polo || 'Documento').trim();
            const flMestre = an.pagina ? `, fl. ${an.pagina}` : '';
            const refMestre = `Ideia ${nAtual} — ${docMestre}${flMestre}`;

            an.subAnotacoes?.forEach(sub => { md += _processarNoMd(sub, refMestre); });

            an.itensCorrelacionados?.forEach((corr, cIdx) => {
                const docCorr = (corr.documento || corr.polo || 'Documento').trim();
                const flCorr = corr.pagina ? `, fl. ${corr.pagina}` : '';
                const refCorr = `Ideia ${nAtual}.${cIdx + 1} — ${docCorr}${flCorr}`;
                corr.subAnotacoes?.forEach(sub => { md += _processarNoMd(sub, refCorr); });
            });
        });

        // Garante emissão das diretrizes do vício principal mesmo quando ainda não há cartões na matriz
        if (viciosDiretrizesEmitidos.size === 0 && topico.vicio && topico.diretrizesPorVicio?.[topico.vicio]) {
            topico.diretrizesPorVicio[topico.vicio].forEach(dir => {
                md += _processarNoMd(dir, `Vício: ${topico.vicio}`);
            });
        }

        if (!nodesEncontrados) {
            md += `*Nenhum nó de ideia elegível para a minuta foi encontrado neste tópico.*\n`;
        }

        let payload = md.trim();

        if (window.QuickRedactManager && typeof window.QuickRedactManager.sanitizarString === 'function') {
            payload = window.QuickRedactManager.sanitizarString(payload);
        } else if (window.RedactionManager && typeof window.RedactionManager.sanitizarTextoGlobal === 'function') {
            payload = window.RedactionManager.sanitizarTextoGlobal(payload);
        }

        navigator.clipboard.writeText(payload).then(() => {
            exibirToast('Minuta de Embargos copiada em Markdown (com regimes editoriais e filtro LGPD)!', 'sucesso');
        });
    }

    return { abrir, fechar, copiarTexto, copiarComoMarkdown };
})();
/* ================================================
   annotation-actions.js
   Gerenciamento de Menus, Formatação Segura (Markdown) e Ações
   ================================================ */

let _menuAnotacaoCtx = null;
let _menuSubAnotacaoCtx = null;
let _editContext = null;

/* --- MENUS CONTEXTUAIS --- */
function abrirMenuAnotacao(topicoId, index, event) {
    event.stopPropagation();
    _menuAnotacaoCtx = { topicoId, index };
    _posicionarMenu('annotation-context-menu', event);
}

// HELPER PRIVADO (Resolução de Referência)
// Atualizado para resolver corretamente strings de Óbices ignorando defaults ('main')
function _resolverSubAlvo(topico, parentIndex, viewSource) {
    const sourceStr = String(viewSource ?? '') || 'main';

    // 1. Tratamento para Global
    if (sourceStr === 'global' || parentIndex === 'global') {
        if (!topico.diretrizesGlobais) topico.diretrizesGlobais = [];
        return { subAnotacoes: topico.diretrizesGlobais }; 
    }
    
    // 2. Tratamento para Óbices (CORRIGIDO AQUI)
    // Verifica se a intenção de Óbice está no parentIndex OU no viewSource
    const isObice = String(parentIndex).startsWith('obice:') || sourceStr.startsWith('obice:');
    
    if (isObice) {
        // Pega a string que efetivamente contém o nome do óbice
        const fonteReal = String(parentIndex).startsWith('obice:') ? parentIndex : sourceStr;
        const nomeObice = String(fonteReal).split('obice:')[1];
        
        if (!topico.diretrizesPorObice) topico.diretrizesPorObice = {};
        if (!topico.diretrizesPorObice[nomeObice]) topico.diretrizesPorObice[nomeObice] = [];
        
        return { subAnotacoes: topico.diretrizesPorObice[nomeObice] };
    }

    // 3. Comportamento Original (Provas Fáticas normais numeradas)
    const cardMestre = topico.anotacoes[parentIndex];
    if (sourceStr === 'main') return cardMestre;
    
    const cIdx = parseInt(sourceStr, 10);
    return cardMestre.itensCorrelacionados[cIdx];
}

window.toggleRevisaoNotaOculta = function(topicoId, parentIndex, viewSource, localIndex, event) {
    event.stopPropagation();
    
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico) return;

    const alvo = _resolverSubAlvo(topico, parentIndex, viewSource);
    const sub = alvo.subAnotacoes[localIndex];

    sub.revisada = !sub.revisada;

    renderizarTopicos(); 
    salvarBackupAutomatico();
};

function abrirMenuSubAnotacao(topicoId, parentIndex, viewSource, localIndex, event) {
    event.stopPropagation();
    
    const topico = topicos.find(t => t.id === topicoId);
    const alvo = _resolverSubAlvo(topico, parentIndex, viewSource);
    const sub = alvo.subAnotacoes[localIndex];

    // --- NOVA LÓGICA: SHIFT + CLICK ---
    if (event.shiftKey) {
        const naoClassificado = (sub.intencao === null || sub.intencao === undefined);
        if (naoClassificado) {
            exibirToast('Ação não classificada. Clique normalmente para definir a intenção para a IA.', 'aviso');
        } else {
            exibirTooltipRapido(sub.intencao, event);
        }
        return; // Impede a abertura do menu completo
    }

    const currentIntent = sub.intencao || 'premissa';
    
    document.querySelectorAll('#sub-annotation-context-menu .btn-intent').forEach(btn => {
        btn.classList.toggle('active-intent', btn.dataset.intent === currentIntent);
    });
    
    // NOVO CONTRATO: ctx exige viewSource e localIndex
    _menuSubAnotacaoCtx = { topicoId, parentIndex, viewSource, localIndex };
    _posicionarMenu('sub-annotation-context-menu', event);
}

function definirIntencaoSubAnotacao(intencaoStr) {
    if (!_menuSubAnotacaoCtx) return;
    
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    if (!topico) return;
    
    const alvo = _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource);
    const sub = alvo.subAnotacoes[_menuSubAnotacaoCtx.localIndex];
    
    // Atualiza o estado
    sub.intencao = intencaoStr;
    
    renderizarTopicos(); 
    salvarBackupAutomatico();
    
    requestAnimationFrame(() => {
        const viewSourceStr = String(_menuSubAnotacaoCtx.viewSource ?? '');
        const seletorSourceSeguro = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
            ? CSS.escape(viewSourceStr)
            : viewSourceStr.replace(/["\\]/g, '\\$&');
        const cardsDestaFonte = document.querySelectorAll(`[data-source="${seletorSourceSeguro}"] .sub-annotation-card`);
        const cardEditado = cardsDestaFonte[_menuSubAnotacaoCtx.localIndex];
        
        if (cardEditado) {
            cardEditado.classList.remove('card-flash-focus');
            void cardEditado.offsetWidth;
            cardEditado.classList.add('card-flash-focus');
        }
    });
    
    const rotulos = {
        'comando': 'Comando Direto',
        'texto': 'Texto Fixo',
        'nota': 'Nota Oculta',
        'premissa': 'Premissa Padrão',
        'veredito': 'Veredito / Conclusão',
        'fundamentacao': 'Lei Seca',
        'refutacao': 'Refutação',
        'preliminar': 'Filtro / Prejudicial',
        'jurisprudencia': 'Jurisprudência Exata',
        'degravacao': 'Degravação Curada'
    };
    exibirToast(`Classificado como: ${rotulos[intencaoStr]}`, 'sucesso');
    document.getElementById('sub-annotation-context-menu').style.display = 'none';
}

function _posicionarMenu(menuId, event) {
    const menu = document.getElementById(menuId);
    menu.style.display = 'flex'; menu.style.visibility = 'hidden';
    const { width: mW, height: mH } = menu.getBoundingClientRect();
    let x = event.clientX + 10; let y = event.clientY - 10;
    if (x + mW > window.innerWidth) x = window.innerWidth - mW - 8;
    if (y + mH > window.innerHeight) y = window.innerHeight - mH - 8;
    if (y < 0) y = 8; if (x < 0) x = 8;
    menu.style.left = x + 'px'; menu.style.top = y + 'px';
    menu.style.visibility = 'visible';
}

/* --- MODAL DE EDIÇÃO E NEGRITO (MARKDOWN) --- */
function editarAnotacao() {
    if (!_menuAnotacaoCtx) return;
    const anotacao = topicos.find(t => t.id === _menuAnotacaoCtx.topicoId).anotacoes[_menuAnotacaoCtx.index];
    if (anotacao.tipo !== 'texto') return exibirToast('Apenas anotações de texto podem ser editadas.', 'aviso');
    abrirModalEdicao({ tipo: 'main', topicoId: _menuAnotacaoCtx.topicoId, parentIndex: _menuAnotacaoCtx.index }, anotacao.conteudo);
    document.getElementById('annotation-context-menu').style.display = 'none';
}

function editarSubAnotacao() {
    if (!_menuSubAnotacaoCtx) return;
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    const alvo = _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource);
    const sub = alvo.subAnotacoes[_menuSubAnotacaoCtx.localIndex];
    
    abrirModalEdicao({ 
        tipo: 'sub', 
        topicoId: _menuSubAnotacaoCtx.topicoId, 
        parentIndex: _menuSubAnotacaoCtx.parentIndex, 
        viewSource: _menuSubAnotacaoCtx.viewSource,
        localIndex: _menuSubAnotacaoCtx.localIndex 
    }, sub.texto);
    document.getElementById('sub-annotation-context-menu').style.display = 'none';
}

function editarItemCorrelacionado() {
    if (!_menuAnotacaoCtx || _menuAnotacaoCtx.cIdx === undefined) return;
    
    const topico = topicos.find(t => t.id === _menuAnotacaoCtx.topicoId);
    const item = topico.anotacoes[_menuAnotacaoCtx.index].itensCorrelacionados[_menuAnotacaoCtx.cIdx];
    
    if (item.tipo !== 'texto') return exibirToast('Apenas anotações de texto podem ser editadas.', 'aviso');
    
    abrirModalEdicao({ 
        tipo: 'correlated', 
        topicoId: _menuAnotacaoCtx.topicoId, 
        parentIndex: _menuAnotacaoCtx.index, 
        cIdx: _menuAnotacaoCtx.cIdx 
    }, item.conteudo);
}

let _editTriggerElement = null;

function abrirModalEdicao(contexto, textoAtual, tituloModal = null, placeholderText = null) {
    _editTriggerElement = document.activeElement;
    _editContext = contexto;

    const modal = document.getElementById('text-edit-modal');
    const editor = document.getElementById('edit-text-input');
    const title = document.getElementById('edit-modal-title');
    const backdrop = document.getElementById('text-edit-backdrop');

    // Limpa qualquer altura inline residual deixada por resize manual anterior
    editor.style.height = '';

    // Aplica modificador dimensional específico quando for edição de Preâmbulo
    if (modal) {
        modal.classList.toggle('is-preambulo', contexto.tipo === 'preambulo');
    }

    // Converte o Markdown salvo em formatação visual real
    editor.innerHTML = window.JurisEditor.markdownParaHtml(textoAtual || '');
    editor.dataset.placeholder = placeholderText || 'Selecione um trecho e aplique formatação...';
    if (title) title.innerHTML = tituloModal || '✏️ Editar Texto';

    editor.dispatchEvent(new Event('input')); // reavalia o estado vazio/placeholder

    if (modal) modal.style.display = 'flex';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'text-edit',
            backdropEl: '#text-edit-backdrop',
            modalEl: modal,
            returnFocusEl: _editTriggerElement,
            initialFocus: () => {
                if (typeof editor.scrollTop === 'number') editor.scrollTop = 0;
                return editor;
            },
            onClose: (ctx) => fecharModalEdicao(ctx)
        });
    } else {
        if (backdrop) backdrop.style.display = 'block';
        setTimeout(() => {
            editor.focus();
            if (typeof editor.scrollTop === 'number') editor.scrollTop = 0;
        }, 50);
    }
}

window.toggleExpandirModalEdicao = function() {
    const modal = document.getElementById('text-edit-modal');
    const editor = document.getElementById('edit-text-input');
    const btn = document.getElementById('btn-expand-editor');
    const label = document.getElementById('btn-expand-editor-label');
    if (!modal || !editor) return;

    // Remove altura inline do resize manual para não conflitar com o Flexbox
    editor.style.height = '';

    const expandido = modal.classList.toggle('is-expanded');
    if (btn) btn.setAttribute('aria-pressed', expandido ? 'true' : 'false');
    if (label) label.textContent = expandido ? 'Restaurar' : 'Expandir';

    editor.focus();
};

function fecharModalEdicao(ctx = {}) {
    _editContext = null;
    const backdrop = document.getElementById('text-edit-backdrop');
    const modal = document.getElementById('text-edit-modal');
    const editor = document.getElementById('edit-text-input');
    const btn = document.getElementById('btn-expand-editor');
    const label = document.getElementById('btn-expand-editor-label');

    if (editor) editor.style.height = '';
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('is-preambulo', 'is-expanded');
    }
    if (btn) btn.setAttribute('aria-pressed', 'false');
    if (label) label.textContent = 'Expandir';

    const shouldRestore = !ctx?.force && ctx?.restoreFocus !== false;
    const closedByManager = Boolean(
        window.JurisBackdrop && window.JurisBackdrop.close('text-edit', { restoreFocus: shouldRestore })
    );
    if (!closedByManager) {
        if (backdrop) backdrop.style.display = 'none';
        if (shouldRestore && _editTriggerElement && typeof _editTriggerElement.focus === 'function') {
            try { _editTriggerElement.focus({ preventScroll: true }); } catch (e) {}
        }
    }
    _editTriggerElement = null;
}

function aplicarNegritoTextarea() {
    if (window.JurisEditor && typeof window.JurisEditor.formatar === 'function') {
        window.JurisEditor.formatar('bold', 'edit-text-input');
    }
}

function salvarEdicaoTexto() {
    const editor = document.getElementById('edit-text-input');
    let novoTexto = window.JurisEditor.htmlParaMarkdown(editor.innerHTML);
    const topico = topicos.find(t => t.id === _editContext.topicoId);
    
    if (_editContext.tipo === 'preambulo') {
        topico[_editContext.campo] = novoTexto;
    } else {
        // [NOVO] Pipeline de Higienização
        novoTexto = window.JurisUtils.limparTextoPDF(novoTexto);

        if (!novoTexto) return exibirToast('O texto não pode ficar vazio.', 'aviso');

        if (_editContext.tipo === 'main') {
            topico.anotacoes[_editContext.parentIndex].conteudo = novoTexto;
        } else if (_editContext.tipo === 'sub') {
            const alvo = _resolverSubAlvo(topico, _editContext.parentIndex, _editContext.viewSource);
            alvo.subAnotacoes[_editContext.localIndex].texto = novoTexto;
        } else if (_editContext.tipo === 'correlated') {
            topico.anotacoes[_editContext.parentIndex].itensCorrelacionados[_editContext.cIdx].conteudo = novoTexto;
        }
    }
    
    renderizarTopicos(); 
    salvarBackupAutomatico();
    exibirToast('Anotação salva com sucesso!', 'sucesso');
    fecharModalEdicao();
}

window.abrirEdicaoPreambulo = function(topicoId, campo) {
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico) return;
    const textoAtual = topico[campo] || '';

    const configCampos = {
        alegacoes: {
            titulo: '🗣️ Editar Fundamentos do Agravo',
            placeholder: 'Sintetize em 1 ou 2 parágrafos os fundamentos pelos quais a parte sustenta o destrancamento do recurso...'
        },
        fundamentos: {
            titulo: '🏛️ Editar Despacho Denegatório',
            placeholder: 'Sintetize ou cole os fundamentos adotados pela decisão que trancou o seguimento do recurso...'
        },
        veredito: {
            titulo: '⭐ Editar Veredito de Admissibilidade',
            placeholder: 'Defina o veredito de admissibilidade para orientar a minuta (ex: negar provimento, destrancar recurso)...'
        }
    };

    const cfg = configCampos[campo] || { titulo: '✏️ Editar Preâmbulo', placeholder: 'Digite o conteúdo...' };
    abrirModalEdicao(
        { tipo: 'preambulo', topicoId: topicoId, campo: campo },
        textoAtual,
        cfg.titulo,
        cfg.placeholder
    );
};



/* --- FUNÇÕES INTEGRAIS MIGRADAS DO APP.JS --- */
function acionarNovoNoIdeia() {
    if (!_menuAnotacaoCtx) return;
    // Captura segura, assumindo null caso acionado a partir de card principal
    const { topicoId, index } = _menuAnotacaoCtx;
    const cIdx = _menuAnotacaoCtx.cIdx ?? null; 
    
    document.getElementById('annotation-context-menu').style.display = 'none';
    adicionarSubAnotacao(topicoId, index, cIdx);
}

/**
 * Transfere tese, teseClassificacao e vicio (AI) de um Card Mestre para seu substituto promovido.
 */
function _transferirMetadadosDeTese(origem, destino) {
    if (!origem || !destino) return;

    if (typeof origem.tese === 'string' && origem.tese.trim() !== '') {
        destino.tese = origem.tese;
    } else {
        delete destino.tese;
    }

    if (origem.teseClassificacao) {
        destino.teseClassificacao = origem.teseClassificacao;
    } else {
        delete destino.teseClassificacao;
    }

    if (!destino.vicio && origem.vicio) {
        destino.vicio = origem.vicio;
    }
}

/**
 * Remove qualquer rastro de tese e classificação de um card rebaixado ou isolado.
 */
function _limparMetadadosDeTese(card) {
    if (!card) return;
    if (window.ThesisGuard && typeof ThesisGuard.limparTeseFantasmaDeCard === 'function') {
        ThesisGuard.limparTeseFantasmaDeCard(card);
    }
    delete card.tese;
    delete card.teseClassificacao;
}

/**
 * Clona um Card Mestre com anexos, promove o 1º anexo a novo Card Mestre
 * preservando tese + teseClassificacao + vicio e retorna o card antigo higienizado.
 */
function _extrairMestrePromovendoAnexo(cardOriginal) {
    const cloneProfundo = structuredClone(cardOriginal);
    const novoMainCard = cloneProfundo.itensCorrelacionados.shift();

    _transferirMetadadosDeTese(cloneProfundo, novoMainCard);
    novoMainCard.itensCorrelacionados = cloneProfundo.itensCorrelacionados;

    const mestreExtraido = structuredClone(cardOriginal);
    mestreExtraido.itensCorrelacionados = [];
    _limparMetadadosDeTese(mestreExtraido);

    return { novoMainCard, mestreExtraido };
}

function excluirAnotacao() {
    if (!_menuAnotacaoCtx) return;
    const { topicoId, index } = _menuAnotacaoCtx;
    const topico = topicos.find(t => t.id === topicoId);
    const cardAlvo = topico.anotacoes[index];
    const ctxAntes = window.ThesisGuard ? ThesisGuard.capturarEstadoAntes(topico) : null;

    // Validação de impacto estrutural
    const temCorrelacionados = cardAlvo.itensCorrelacionados && cardAlvo.itensCorrelacionados.length > 0;
    const temSub = cardAlvo.subAnotacoes && cardAlvo.subAnotacoes.length > 0;

    if (temCorrelacionados) {
        const msg = '⚠️ ATENÇÃO: Esta prova é um Card Mestre e agrupa outros itens.\n\nDeseja excluir apenas esta prova principal e PROMOVER a próxima do grupo para assumir o seu lugar?';
        if (!confirm(msg)) return;

        const { novoMainCard } = _extrairMestrePromovendoAnexo(cardAlvo);

        // 1. Mutação DIRETA na memória global (Garante o funcionamento sem depender do Store)
        topico.anotacoes[index] = novoMainCard;

        // 2. Despacho secundário (Mantém o log de estado se o Redux/Store estiver ativo)
        if (window.Store) {
            window.Store.dispatch({ type: 'UPDATE_ITEM', payload: { topicoId, index, novoItem: novoMainCard } });
        }
        
        exibirToast('Prova principal excluída. Item agrupado promovido a Mestre.', 'sucesso');
        
    } else {
        // Deleção Padrão
        let msg = 'Excluir esta prova? A ação não pode ser desfeita.';
        if (temSub) {
            msg = 'Excluir esta prova e todos os seus Nós de Ideia atrelados a ela?';
        }
        if (!confirm(msg)) return;

        // 1. Mutação DIRETA na memória global
        topico.anotacoes.splice(index, 1);

        // 2. Despacho secundário
        if (window.Store) {
            window.Store.dispatch({ type: 'DELETE_ITEM', payload: { topicoId, index } });
        }
        
        exibirToast('Anotação excluída com sucesso.', 'sucesso');
    }

    // A SOLUÇÃO DO BUG: Execução INCONDICIONAL
    // Fora de qualquer bloco "if". A tela repinta instantaneamente e reorganiza os números.
    renderizarTopicos(); 
    if (window.ThesisGuard) ThesisGuard.verificarAposMutacao(topico, ctxAntes);
    salvarBackupAutomatico();
    if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
    
    // Limpeza rigorosa do menu contextual e ponteiros
    _menuAnotacaoCtx = null;
    const menuCtx = document.getElementById('annotation-context-menu');
    if (menuCtx) menuCtx.style.display = 'none';
}

let _reordenarCtx = null;

function reordenarAnotacao() {
    if (!_menuAnotacaoCtx) return;
    const { topicoId, index } = _menuAnotacaoCtx;
    const topico = topicos.find(t => t.id === topicoId);
    if (topico.anotacoes.length <= 1) return exibirToast('Apenas uma anotação existente.', 'aviso');

    abrirModalReordenar('main', topicoId, index, topico.anotacoes.length);
    document.getElementById('annotation-context-menu').style.display = 'none';
}

function excluirSubAnotacao() {
    if (!_menuSubAnotacaoCtx) return;
    if (!confirm('Excluir esta ideia secundária?')) return;
    
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    const alvo = _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource);
    
    alvo.subAnotacoes.splice(_menuSubAnotacaoCtx.localIndex, 1);
    
    renderizarTopicos(); salvarBackupAutomatico();
    document.getElementById('sub-annotation-context-menu').style.display = 'none';
}

/* ================================================
   1. ATUALIZAÇÃO: REORDENAÇÃO DE SUB-NÓS (Integração)
   ================================================ */

// Função acionada pelo novo botão no menu contextual
function acionarReordenarSub() {
    if (!_menuSubAnotacaoCtx) return;
    
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    const alvo = _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource);
    const total = alvo.subAnotacoes.length;
    
    if (total <= 1) return exibirToast('Apenas uma anotação existente neste grupo.', 'aviso');
    
    abrirModalReordenar('sub', _menuSubAnotacaoCtx.topicoId, _menuSubAnotacaoCtx.parentIndex, total, _menuSubAnotacaoCtx.localIndex);
    document.getElementById('sub-annotation-context-menu').style.display = 'none';
}

function abrirModalReordenar(tipo, topicoId, index, total, subIndex = null) {
    _reordenarCtx = { tipo, topicoId, index, total, subIndex };
    const posAtual = tipo === 'main' ? index + 1 : subIndex + 1;

    document.getElementById('input-nova-posicao').value = posAtual;
    document.getElementById('input-nova-posicao').max = total;

    const modalReordenar = document.getElementById('modal-reordenar');
    if (modalReordenar) modalReordenar.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'reordenar',
            backdropEl: '#reordenar-modal-backdrop',
            modalEl: modalReordenar,
            initialFocus: '#input-nova-posicao',
            onClose: (ctx) => fecharModalReordenar(ctx)
        });
    } else {
        const bk = document.getElementById('reordenar-modal-backdrop');
        if (bk) bk.style.display = 'block';
    }
}

function fecharModalReordenar(ctx = {}) {
    const modalReordenar = document.getElementById('modal-reordenar');
    if (modalReordenar) modalReordenar.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('reordenar', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
    } else {
        const bk = document.getElementById('reordenar-modal-backdrop');
        if (bk) bk.style.display = 'none';
    }
    _reordenarCtx = null;
}

function confirmarReordenacaoPosicao() {
    if (!_reordenarCtx) return;
    const topico = topicos.find(t => t.id === _reordenarCtx.topicoId);
    const novaPos = parseInt(document.getElementById('input-nova-posicao').value, 10);

    if (isNaN(novaPos) || novaPos < 1 || novaPos > _reordenarCtx.total) {
        return exibirToast(`Posição inválida. Escolha entre 1 e ${_reordenarCtx.total}.`, 'erro');
    }

    if (_reordenarCtx.tipo === 'main') {
        const [item] = topico.anotacoes.splice(_reordenarCtx.index, 1);
        topico.anotacoes.splice(novaPos - 1, 0, item);
    } else if (_reordenarCtx.tipo === 'sub') {
        // Novo suporte arquitetural para nós de ideia
        const alvo = _resolverSubAlvo(topico, _reordenarCtx.index, _menuSubAnotacaoCtx.viewSource);
        const [item] = alvo.subAnotacoes.splice(_reordenarCtx.subIndex, 1);
        alvo.subAnotacoes.splice(novaPos - 1, 0, item);
    }

    renderizarTopicos(); salvarBackupAutomatico();
    if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
    fecharModalReordenar();
    exibirToast('Item reposicionado com sucesso.', 'sucesso');
    _menuAnotacaoCtx = null;
    _menuSubAnotacaoCtx = null;
}

/* ================================================
   2. NOVA FUNCIONALIDADE: TRANSFERÊNCIA INTELIGENTE
   ================================================ */

window.adicionarCitacaoExpressa = function(topicoId, parentIndex, cIdx) {
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico) return;

    // 1. Resolve o Alvo: Card Mestre ou Item Correlacionado
    const cardMestre = topico.anotacoes[parentIndex];
    const alvo = (cIdx !== null && cIdx !== undefined) 
        ? cardMestre.itensCorrelacionados[cIdx] 
        : cardMestre;
    
    // 2. Extração segura dos metadados do alvo correto
    const docNome = alvo.documento || alvo.polo || 'Documento';
    const idInfo = alvo.pjeId || 'não informado';
    const flInfo = alvo.pagina || 'não informada';
    
    // 3. SANITIZAÇÃO CRÍTICA (Evita Prompt Injection e quebra de Markdown)
    let textoCru = alvo.conteudo || "";
    if (window.JurisUtils && window.JurisUtils.limparTextoPDF) {
        textoCru = window.JurisUtils.limparTextoPDF(textoCru);
    }
    textoCru = textoCru.replace(/\n/g, ' ').replace(/"/g, "'");

    // 4. Engenharia de Prompt
    const comandoLiteral = `Transcreva expressamente o trecho do documento **${docNome}** (Id. ${idInfo} - fl. ${flInfo}), inserindo a seguinte citação literal entre aspas e em itálico:\n\n*"${textoCru}"*`;

    // 5. Criação do Objeto "Nó de Ideia" classificado como Comando
    const novoNoComando = {
        uuid: 'id-' + Math.random().toString(36).substr(2, 9) + '-' + Date.now().toString(36),
        texto: comandoLiteral,
        intencao: 'comando', 
        revisada: false,
        timestamp: Date.now()
    };

    // 6. Mutação de Estado (Sempre ancorado ao alvo específico extraído)
    if (!alvo.subAnotacoes) alvo.subAnotacoes = [];
    alvo.subAnotacoes.push(novoNoComando);

    // 7. Commit e Re-renderização
    if(window.renderizarTopicos) renderizarTopicos();
    if(window.salvarBackupAutomatico) salvarBackupAutomatico();
    if(window.exibirToast) exibirToast('Citação expressa vinculada ao Card!', 'sucesso');

    // 8. MICROINTERAÇÃO DE UX (Scroll Suave e Destaque Visual)
    window.JurisUX.scrollToLastSubNode(`timeline-wrapper-${cardMestre.uuid || parentIndex}`);
};

// ================================================
// HELPER DE MICROINTERAÇÃO GLOBAL (JURIS UX)
// ================================================
window.JurisUX = window.JurisUX || {};
window.JurisUX.scrollToLastSubNode = function(masterWrapperId) {
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            const masterWrapper = document.getElementById(masterWrapperId);
            if (!masterWrapper) return;

            const subNodes = masterWrapper.querySelectorAll('.sub-annotations-wrapper .sub-annotation-item');
            if (subNodes.length === 0) return;
            const targetNode = subNodes[subNodes.length - 1];
            
            const scrollContainer = document.getElementById('history-container');
            if (targetNode && scrollContainer) {
                const containerRect = scrollContainer.getBoundingClientRect();
                const targetRect = targetNode.getBoundingClientRect();
                const offset = (targetRect.top - containerRect.top) + scrollContainer.scrollTop - 20;
                
                scrollContainer.scrollTo({ top: offset, behavior: 'smooth' });
                
                const innerCard = targetNode.querySelector('.sub-annotation-card');
                if (innerCard) {
                    innerCard.classList.remove('card-flash-focus');
                    void innerCard.offsetWidth;
                    innerCard.classList.add('card-flash-focus');
                }
            }
        });
    });
};

// ================================================
// FUNÇÃO GLOBAL: DEGRAVAÇÃO EXPRESSA
// ================================================
window.adicionarDegravacaoExpressa = function(topicoId, parentIndex, cIdx) {
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico) return;

    const cardMestre = topico.anotacoes[parentIndex];
    const alvo = (cIdx !== null && cIdx !== undefined) 
        ? cardMestre.itensCorrelacionados[cIdx] 
        : cardMestre;
    
    if (alvo.tipo !== 'audio') return;

    if (!window.TopicsManager || typeof window.TopicsManager.obterDadosAudioSeguros !== 'function') {
        if(window.exibirToast) exibirToast('Erro: Módulo de áudio não acessível.', 'erro');
        return;
    }

    const dadosAudio = window.TopicsManager.obterDadosAudioSeguros(alvo);

    if (!dadosAudio || dadosAudio.isCorrompido) {
        if(window.exibirToast) exibirToast('Áudio corrompido ou sem dados legíveis.', 'erro');
        return;
    }

    if (!dadosAudio.transcricao || !dadosAudio.transcricao.trim()) {
        if(window.exibirToast) exibirToast('Aviso: Este áudio não possui degravação salva para ser citada.', 'aviso');
        return;
    }

    let textoSeguro = dadosAudio.transcricao.replace(/\n/g, ' ').replace(/"/g, "'").trim();
    if (window.JurisUtils && window.JurisUtils.limparTextoPDF) {
        textoSeguro = window.JurisUtils.limparTextoPDF(textoSeguro);
    }

    const docNome = alvo.documento || alvo.polo || 'Ata de Audiência';
    const orador = dadosAudio.orador || "Orador";
    const tempoFormatado = dadosAudio.rotuloTempo || "Tempo indefinido";

    const comandoLiteral = `Transcreva expressamente o trecho do depoimento de **${orador}** (${docNome}), conforme extraído do registro audiovisual (${tempoFormatado}), inserindo a seguinte citação literal entre aspas e em itálico:\n\n*"${textoSeguro}"*`;

    const novoNoComando = {
        uuid: 'id-' + Math.random().toString(36).substr(2, 9) + '-' + Date.now().toString(36),
        texto: comandoLiteral,
        intencao: 'degravacao', 
        revisada: false,
        timestamp: Date.now()
    };

    if (!alvo.subAnotacoes) alvo.subAnotacoes = [];
    alvo.subAnotacoes.push(novoNoComando);

    if(window.renderizarTopicos) renderizarTopicos();
    if(window.salvarBackupAutomatico) salvarBackupAutomatico();
    if(window.exibirToast) exibirToast('Degravação expressa vinculada à oitiva!', 'sucesso');

    window.JurisUX.scrollToLastSubNode(`timeline-wrapper-${cardMestre.uuid || parentIndex}`);
};

window.criarPilhaDeIdeias = function() {
    if (!_menuSubAnotacaoCtx) return;
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    const alvo = _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource);
    const sub = alvo.subAnotacoes[_menuSubAnotacaoCtx.localIndex];
    
    if (sub.grupoId) return exibirToast('Este nó já está agrupado.', 'aviso');

    sub.grupoId = 'grp-' + Date.now().toString(36);
    renderizarTopicos(); 
    salvarBackupAutomatico();
    document.getElementById('sub-annotation-context-menu').style.display = 'none';
    exibirToast('Pilha criada! Transfira outros nós para ela.', 'sucesso');
};

function abrirModalTransferirSubAnotacao() {
    if (!_menuSubAnotacaoCtx) return;
    document.getElementById('sub-annotation-context-menu').style.display = 'none';
    
    document.getElementById('input-transferir-sub-destino').value = '';
    document.getElementById('transfer-sub-target-box').style.display = 'none';
    document.getElementById('select-transferir-sub-alvo').innerHTML = '';
    
    const modalTransferir = document.getElementById('modal-transferir-sub');
    if (modalTransferir) modalTransferir.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'transferir-sub',
            backdropEl: '#transferir-sub-backdrop',
            modalEl: modalTransferir,
            initialFocus: '#input-transferir-sub-destino',
            onClose: (ctx) => fecharModalTransferirSub(ctx)
        });
    } else {
        const bk = document.getElementById('transferir-sub-backdrop');
        if (bk) bk.style.display = 'block';
        setTimeout(() => document.getElementById('input-transferir-sub-destino')?.focus(), 50);
    }
}

function fecharModalTransferirSub(ctx = {}) {
    const modalTransferir = document.getElementById('modal-transferir-sub');
    if (modalTransferir) modalTransferir.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('transferir-sub', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
    } else {
        const bk = document.getElementById('transferir-sub-backdrop');
        if (bk) bk.style.display = 'none';
    }
}

// Helper: Extrai um snippet seguro para montar os rótulos do select
function _gerarSnippetCard(item) {
    const docTag = item.documento || item.polo || 'Item não nomeado';
    let snippet = '';
    
    if (item.tipo === 'texto') {
        // Remove quebras de linha e limita a 25 caracteres
        const limpo = item.conteudo.replace(/<[^>]*>?/gm, '').substring(0, 25);
        snippet = `[T] "${limpo}..."`;
    } else if (item.tipo === 'audio') {
        snippet = `[Áudio]`;
    } else if (item.tipo === 'imagem') {
        snippet = `[Imagem]`;
    }
    return `${docTag} - ${snippet}`;
}

function carregarSubAlvosTransferencia() {
    if (!_menuSubAnotacaoCtx) return;
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    const inputVal = parseInt(document.getElementById('input-transferir-sub-destino').value, 10);
    const targetBox = document.getElementById('transfer-sub-target-box');
    const select = document.getElementById('select-transferir-sub-alvo');
    
    select.innerHTML = '';
    targetBox.style.display = 'none';

    if (isNaN(inputVal) || inputVal < 1 || inputVal > topico.anotacoes.length) return;

    const cardDestino = topico.anotacoes[inputVal - 1];
    
    // Mapeamento dinâmico de pilhas (Grupos) existentes no card alvo
    const gruposEncontrados = new Set();
    const mapearGrupos = (subArr) => {
        if(subArr) subArr.forEach(s => { if(s.grupoId) gruposEncontrados.add(s.grupoId); });
    };
    
    mapearGrupos(cardDestino.subAnotacoes);
    if(cardDestino.itensCorrelacionados) cardDestino.itensCorrelacionados.forEach(ic => mapearGrupos(ic.subAnotacoes));

    // Adiciona opções padrão (Mestre e Anexos)
    if (cardDestino.itensCorrelacionados && cardDestino.itensCorrelacionados.length > 0) {
        select.appendChild(new Option(`🌟 Mestre: ${_gerarSnippetCard(cardDestino)}`, 'main'));
        cardDestino.itensCorrelacionados.forEach((item, idx) => {
            select.appendChild(new Option(`↳ Anexo: ${_gerarSnippetCard(item)}`, idx));
        });
    } else {
        select.appendChild(new Option(`🌟 Mestre: ${_gerarSnippetCard(cardDestino)}`, 'main'));
    }

    // Injeta as Pilhas encontradas
    if (gruposEncontrados.size > 0) {
        const divider = document.createElement('option');
        divider.disabled = true; divider.text = "── Pilhas Existentes ──";
        select.appendChild(divider);
        
        let counter = 1;
        gruposEncontrados.forEach(grpId => {
            select.appendChild(new Option(`📚 Transferir para a Pilha (${counter++})`, `pilha|${grpId}`));
        });
    }
    
    targetBox.style.display = 'flex';
}

function confirmarTransferenciaSub() {
    if (!_menuSubAnotacaoCtx) return;
    const topico = topicos.find(t => t.id === _menuSubAnotacaoCtx.topicoId);
    const destinoTarget = parseInt(document.getElementById('input-transferir-sub-destino').value, 10);
    
    if (isNaN(destinoTarget) || destinoTarget < 1 || destinoTarget > topico.anotacoes.length) {
        return exibirToast(`Destino inválido. Escolha um número entre 1 e ${topico.anotacoes.length}.`, 'erro');
    }
    
    const destinoIndex = destinoTarget - 1;
    const cardDestino = topico.anotacoes[destinoIndex];
    const selectVal = document.getElementById('select-transferir-sub-alvo').value;
    
    // Se o usuário selecionou enviar para uma Pilha
    if (selectVal.startsWith('pilha|')) {
        const grupoAlvo = selectVal.split('|')[1];
        const alvoOrigem = _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource);
        
        // Remove da origem
        const noTransferido = alvoOrigem.subAnotacoes.splice(_menuSubAnotacaoCtx.localIndex, 1)[0];
        
        // Aplica o grupo e joga na raiz do Card Mestre de destino
        noTransferido.grupoId = grupoAlvo;
        if (!cardDestino.subAnotacoes) cardDestino.subAnotacoes = [];
        cardDestino.subAnotacoes.push(noTransferido);
        
        fecharModalTransferirSub();
        renderizarTopicos();
        salvarBackupAutomatico();
        exibirToast('Nó empilhado com sucesso!', 'sucesso');
        _menuSubAnotacaoCtx = null;
        return;
    }
    
    // Fluxo Padrão (Mestre ou Anexo)
    let alvoFinal = cardDestino; 
    let alvoViewSource = 'main';
    if (selectVal !== 'main') {
        alvoViewSource = selectVal;
        alvoFinal = cardDestino.itensCorrelacionados[parseInt(selectVal, 10)];
    }

    const alvoOrigem = _resolverSubAlvo(topico, _menuSubAnotacaoCtx.parentIndex, _menuSubAnotacaoCtx.viewSource);
    
    if (destinoIndex === _menuSubAnotacaoCtx.parentIndex && alvoViewSource === String(_menuSubAnotacaoCtx.viewSource)) {
        fecharModalTransferirSub();
        return exibirToast('O nó já pertence a esta prova. Nenhuma alteração realizada.', 'aviso');
    }

    const noTransferido = alvoOrigem.subAnotacoes.splice(_menuSubAnotacaoCtx.localIndex, 1)[0];
    delete noTransferido.grupoId; // Remove grupoId se estiver sendo movido para fora de uma pilha
    
    if (!alvoFinal.subAnotacoes) alvoFinal.subAnotacoes = [];
    alvoFinal.subAnotacoes.push(noTransferido);
    
    fecharModalTransferirSub();
    renderizarTopicos();
    salvarBackupAutomatico();
    exibirToast(`Nó transferido com sucesso!`, 'sucesso');
    _menuSubAnotacaoCtx = null;
}

function excluirItemCorrelacionado(topicoId, parentIndex, correlacionadoIndex) {
    if (!confirm('Excluir este item correlacionado?')) return;
    topicos.find(t => t.id === topicoId).anotacoes[parentIndex].itensCorrelacionados.splice(correlacionadoIndex, 1);
    renderizarTopicos(); salvarBackupAutomatico();
    if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
    exibirToast('Item correlacionado excluído.', 'sucesso');
}

function adicionarSubAnotacao(topicoId, anotacaoIndex, cIdx = null) {
    const existing = document.getElementById('sub-input-active');
    if (existing) {
        const mesmoCont = existing.dataset.forTopico === topicoId && existing.dataset.forIndex === String(anotacaoIndex);
        existing.remove();
        if (mesmoCont) return;
    }
    
    const painel = document.createElement('div');
    painel.id = 'sub-input-active'; 
    painel.className = 'sub-input-panel';
    painel.dataset.forTopico = topicoId; 
    painel.dataset.forIndex = String(anotacaoIndex); // Força string
    
    // Margem superior ajustada para não colar no título limpo (Conforme plano do Arquiteto)
    if (String(anotacaoIndex) === 'global' || String(anotacaoIndex).startsWith('obice:')) {
        painel.style.marginTop = '12px';
    }
    
    const argCidx = cIdx != null ? cIdx : 'null';
    
    painel.innerHTML = `
        <textarea id="sub-input-text" class="sub-input-textarea" placeholder="Digite a ideia secundária..." rows="3"></textarea>
        <div class="sub-input-actions">
            <button class="sub-input-btn-icon confirm" title="Confirmar (Ctrl+Enter)" onclick="confirmarSubAnotacao('${topicoId}', '${anotacaoIndex}', ${argCidx})">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
            </button>
            <button class="sub-input-btn-icon cancel" title="Cancelar" onclick="document.getElementById('sub-input-active').remove()">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
        </div>`;
        
    const topicoTarget = topicos.find(t => t.id === topicoId);
    let masterWrapperId = '';

    // ==========================================
    // NOVA LÓGICA DE ANCORAGEM
    // ==========================================
    if (anotacaoIndex === 'global') {
        masterWrapperId = 'timeline-wrapper-global';
    } else if (String(anotacaoIndex).startsWith('obice:')) {
        const nomeObice = String(anotacaoIndex).split('obice:')[1];
        const idObiceSeguro = nomeObice.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]/g, '_');
        masterWrapperId = `timeline-wrapper-obice-${idObiceSeguro}`;
    } else {
        const uuidTarget = topicoTarget && topicoTarget.anotacoes[anotacaoIndex] ? topicoTarget.anotacoes[anotacaoIndex].uuid : null;
        masterWrapperId = uuidTarget ? `timeline-wrapper-${uuidTarget}` : `timeline-wrapper-${anotacaoIndex}`;
    }

    const masterWrapper = document.getElementById(masterWrapperId);
    if (masterWrapper) {
        let mountPoint = masterWrapper.querySelector('.main-card-wrapper');
        if (cIdx != null && String(anotacaoIndex) !== 'global' && !String(anotacaoIndex).startsWith('obice:')) {
            const correlatedItem = mountPoint.querySelector(`.correlated-item-wrapper[data-cidx="${cIdx}"]`);
            if (correlatedItem) mountPoint = correlatedItem;
        }
        mountPoint.appendChild(painel); 
        
        const textarea = document.getElementById('sub-input-text');
        textarea.focus();
        textarea.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') document.getElementById('sub-input-active').remove();
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') confirmarSubAnotacao(topicoId, anotacaoIndex, cIdx);
        });
    }
}

function confirmarSubAnotacao(topicoId, anotacaoIndex, cIdx = null) {
    const textarea = document.getElementById('sub-input-text');
    
    // [NOVO] Higieniza o texto colado/digitado no Nó de Ideia
    let texto = textarea ? textarea.value.trim() : '';
    texto = window.JurisUtils.limparTextoPDF(texto);
    
    if (!texto) return exibirToast('Digite uma observação.', 'aviso');
    
    const topico = topicos.find(t => t.id === topicoId);
    const viewSource = cIdx != null ? String(cIdx) : 'main';
    const alvo = _resolverSubAlvo(topico, anotacaoIndex, viewSource);
    
    if (!alvo.subAnotacoes) alvo.subAnotacoes = [];
    alvo.subAnotacoes.push({ 
        uuid: 'id-' + Math.random().toString(36).substr(2, 9) + '-' + Date.now().toString(36),
        texto, 
        revisada: false,
        timestamp: Date.now() 
    });
    
    document.getElementById('sub-input-active').remove();
    renderizarTopicos(); 
    salvarBackupAutomatico();
    exibirToast('Observação secundária vinculada.', 'sucesso');
}

/* ================================================
   SISTEMA DE CLASSIFICAÇÃO, AUTO-TESE IA E REDAÇÃO DE TESES (AI)
   ================================================ */
let _ideiaContextoTese = null;
let _autoTeseRequestId = 0; // Controle monotônico contra Race Conditions assíncronas

// Mapa de Fallback seguro caso TopicsManager.MAPA_TESE_ICONES não esteja exposto no módulo AI
const _MAPA_TESE_ICONES_FALLBACK = {
    neutro: {
        label: 'Tese Neutra',
        classeCss: 'tese-neutro',
        spriteId: '#icon-tese-neutro',
        textColor: '#64748b',
        title: 'Clique para alternar: Neutro ➔ Autora ➔ Ré ➔ Juízo'
    },
    autora: {
        label: 'Tese da Autora',
        classeCss: 'tese-autora',
        spriteId: '#icon-tese-autora',
        textColor: '#1565c0',
        title: 'Origem: Parte Autora / Agravante (Clique para alternar)'
    },
    re: {
        label: 'Tese da Ré',
        classeCss: 'tese-re',
        spriteId: '#icon-tese-re',
        textColor: '#c62828',
        title: 'Origem: Parte Ré / Agravada (Clique para alternar)'
    },
    juizo: {
        label: 'Fundamento do Juízo',
        classeCss: 'tese-juizo',
        spriteId: '#icon-tese-juizo',
        textColor: '#6a1b9a',
        title: 'Origem: Juízo / Decisão Denegatória (Clique para alternar)'
    }
};

function _obterMapaTeseIcones() {
    return (window.TopicsManager && window.TopicsManager.MAPA_TESE_ICONES)
        ? window.TopicsManager.MAPA_TESE_ICONES
        : _MAPA_TESE_ICONES_FALLBACK;
}

function _sanitizarTextoParaIA(textoBruto, limiteCaracteres = 500) {
    if (window.JurisUtils && typeof window.JurisUtils.sanitizarParaIA === 'function') {
        return window.JurisUtils.sanitizarParaIA(textoBruto, limiteCaracteres);
    }
    if (!textoBruto || typeof textoBruto !== 'string') return '';
    const limpo = textoBruto.replace(/\s+/g, ' ').trim();
    return limpo.length > limiteCaracteres ? limpo.slice(0, limiteCaracteres).trimEnd() + '...' : limpo;
}

function _extrairResumoBlocoParaAutoTese(cardMestre, nomeTopico, tipoObiceTopico) {
    const obiceHeader = tipoObiceTopico ? ` | Hipótese de Cabimento: ${_sanitizarTextoParaIA(tipoObiceTopico, 40)}` : '';
    const linhas = [`Tópico Processual: ${_sanitizarTextoParaIA(nomeTopico || 'Geral', 120)}${obiceHeader}`];
    let possuiConteudoUtil = false;

    const sanitizarComTarjas = (card, txt) => (window.RedactionManager?.sanitizarConteudoCartao)
        ? window.RedactionManager.sanitizarConteudoCartao(card, txt)
        : txt;

    const extrairDeCard = (card, rotulo) => {
        const doc = _sanitizarTextoParaIA(card.documento || 'Documento', 80);
        const polo = card.polo ? ` | Polo/Origem: ${_sanitizarTextoParaIA(card.polo, 60)}` : '';
        const vicio = card.vicio ? ` | Pressuposto/Óbice: ${_sanitizarTextoParaIA(sanitizarComTarjas(card, card.vicio), 40)}` : '';
        linhas.push(`\n[${rotulo} — Peça: ${doc}${polo}${vicio}]`);

        if (card.tipo === 'texto' && card.conteudo) {
            const trecho = _sanitizarTextoParaIA(sanitizarComTarjas(card, card.conteudo), 550);
            if (trecho) {
                linhas.push(`Trecho extraído: "${trecho}"`);
                possuiConteudoUtil = true;
            }
        } else if (card.tipo === 'audio' && card.conteudo) {
            try {
                const d = JSON.parse(card.conteudo);
                if (d.orador) linhas.push(`Orador: ${_sanitizarTextoParaIA(sanitizarComTarjas(card, d.orador), 80)}`);
                if (d.transcricao) {
                    const deg = _sanitizarTextoParaIA(sanitizarComTarjas(card, d.transcricao), 500);
                    if (deg) {
                        linhas.push(`Degravação: "${deg}"`);
                        possuiConteudoUtil = true;
                    }
                }
            } catch (e) {}
        }

        if (card.comentario) {
            const obs = _sanitizarTextoParaIA(sanitizarComTarjas(card, card.comentario), 350);
            if (obs) {
                linhas.push(`Observação do Assessor: "${obs}"`);
                possuiConteudoUtil = true;
            }
        }

        if (Array.isArray(card.subAnotacoes) && card.subAnotacoes.length > 0) {
            card.subAnotacoes.forEach((sub, idx) => {
                // Trava ética: ignora estritamente Notas Internas Ocultas (intencao === 'nota')
                if (sub.intencao !== 'nota' && sub.texto) {
                    const textoSub = _sanitizarTextoParaIA(sanitizarComTarjas(card, sub.texto), 380);
                    if (textoSub) {
                        const tagIntencao = sub.intencao ? `[${sub.intencao.toUpperCase()}] ` : '';
                        linhas.push(`  -> Nó de Ideia ${idx + 1}: ${tagIntencao}${textoSub}`);
                        possuiConteudoUtil = true;
                    }
                }
            });
        }
    };

    extrairDeCard(cardMestre, 'Card Principal');

    if (Array.isArray(cardMestre.itensCorrelacionados) && cardMestre.itensCorrelacionados.length > 0) {
        // Limita a leitura aos primeiros 5 itens correlacionados para proteger o orçamento de tokens
        cardMestre.itensCorrelacionados.slice(0, 5).forEach((corr, idx) => {
            extrairDeCard(corr, `Prova Agrupada ${idx + 1}`);
        });
    }

    return possuiConteudoUtil ? linhas.join('\n') : '';
}

function _restaurarEstadoBotaoAutoTese() {
    const btnIA = document.getElementById('btn-auto-tese-ia');
    if (!btnIA) return;
    btnIA.classList.remove('is-thinking');
    btnIA.disabled = false;
    const txtBtn = btnIA.querySelector('.btn-auto-tese-text');
    if (txtBtn) txtBtn.textContent = '✨ Sugerir com IA';
}

function _aplicarVisualBotaoTese(chave) {
    const btn = document.getElementById('btn-classificacao-tese');
    const iconSpan = document.getElementById('icone-classificacao-tese');
    const textSpan = document.getElementById('texto-classificacao-tese');
    
    if (!btn) return;
    
    const mapa = _obterMapaTeseIcones();
    const config = mapa[chave] || mapa['neutro'];
    
    btn.dataset.classificacao = chave;
    btn.title = config.title;
    
    if (iconSpan) {
        iconSpan.className = `tese-icon-circle ${config.classeCss}`;
        iconSpan.innerHTML = `<svg><use href="${config.spriteId}"></use></svg>`;
    }
    
    if (textSpan) {
        textSpan.textContent = config.label;
        textSpan.style.color = config.textColor;
    }
}

window.ciclarClassificacaoTese = function(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }
    
    const btn = document.getElementById('btn-classificacao-tese');
    if (!btn) return;
    
    const ordem = ['neutro', 'autora', 're', 'juizo'];
    const classeAtual = btn.dataset.classificacao || 'neutro';
    const proxIndex = (ordem.indexOf(classeAtual) + 1) % ordem.length;
    const novaClasse = ordem[proxIndex];
    
    _aplicarVisualBotaoTese(novaClasse);
    
    const iconSpan = document.getElementById('icone-classificacao-tese');
    if (iconSpan) {
        iconSpan.style.transform = 'scale(0.8)';
        setTimeout(() => {
            iconSpan.style.transform = 'scale(1)';
        }, 100);
    }
};

window.acionarAutoTeseIA = async function(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }

    if (typeof window.verificarSegurancaLGPDExportacao === 'function' && !window.verificarSegurancaLGPDExportacao()) {
        return;
    }

    if (!_ideiaContextoTese) return;

    // Snapshot imutável de contexto e geração do token de sessão contra Race Conditions
    const snapshotTopicoId = _ideiaContextoTese.topicoId;
    const snapshotIndex = _ideiaContextoTese.index;
    const currentReqId = ++_autoTeseRequestId;

    const topico = topicos.find(t => t.id === snapshotTopicoId);
    if (!topico || !topico.anotacoes[snapshotIndex]) return;

    if (!window.AIRecommendationManager || typeof window.AIRecommendationManager.gerarAutoTese !== 'function') {
        return exibirToast('Serviço de IA não está disponível.', 'erro');
    }

    const cardMestre = topico.anotacoes[snapshotIndex];
    const contextoSanitizado = _extrairResumoBlocoParaAutoTese(cardMestre, topico.nome, topico.tipoObice || topico.vicio);

    if (!contextoSanitizado) {
        return exibirToast('Adicione um trecho de texto, observação ou nó de ideia antes de pedir sugestão à IA.', 'aviso');
    }

    const btnIA = document.getElementById('btn-auto-tese-ia');
    const txtBtn = btnIA ? btnIA.querySelector('.btn-auto-tese-text') : null;

    if (btnIA) {
        btnIA.classList.add('is-thinking');
        btnIA.disabled = true;
    }
    if (txtBtn) txtBtn.textContent = 'Analisando bloco...';

    try {
        const resultado = await window.AIRecommendationManager.gerarAutoTese(contextoSanitizado);

        // GUARD CLAUSE CRÍTICO: Verifica se o modal continua aberto para o MESMO card e na MESMA requisição
        const modalEl = document.getElementById('modal-editar-tese');
        const modalContinuaAberto = modalEl && modalEl.style.display === 'flex';
        const contextoIntacto = _ideiaContextoTese &&
                                _ideiaContextoTese.topicoId === snapshotTopicoId &&
                                _ideiaContextoTese.index === snapshotIndex;

        if (currentReqId !== _autoTeseRequestId || !modalContinuaAberto || !contextoIntacto) {
            return; // Aborta silenciosamente: o usuário fechou ou trocou de card
        }

        const textarea = document.getElementById('input-texto-tese');
        if (resultado.tese && textarea) {
            textarea.value = resultado.tese;
            textarea.classList.remove('card-flash-focus');
            void textarea.offsetWidth;
            textarea.classList.add('card-flash-focus');
            textarea.focus();
            textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        }

        if (resultado.classificacao) {
            _aplicarVisualBotaoTese(resultado.classificacao);
            const iconSpan = document.getElementById('icone-classificacao-tese');
            if (iconSpan) {
                iconSpan.style.transform = 'scale(1.22)';
                setTimeout(() => { iconSpan.style.transform = 'scale(1)'; }, 180);
            }
        }

        exibirToast('Tese e classificação sugeridas pela IA! ✨', 'sucesso');
    } catch (err) {
        if (currentReqId !== _autoTeseRequestId) return;
        console.warn('[Auto-Tese IA]', err);
        exibirToast(err.message || 'Falha ao gerar sugestão de tese.', 'erro');
    } finally {
        if (currentReqId === _autoTeseRequestId) {
            _restaurarEstadoBotaoAutoTese();
        }
    }
};

window.handleModalTeseKeydown = function(event) {
    if (window.JurisBackdrop && window.JurisBackdrop.getTop()?.id !== 'editar-tese') return;

    // Ctrl+Enter ou Cmd+Enter salva imediatamente a tese
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        salvarTese();
        return;
    }
    // Alt+S dispara a sugestão com IA sem tirar a mão do teclado
    if (event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        acionarAutoTeseIA(event);
        return;
    }
    // Fallback para Escape caso JurisBackdrop não esteja carregado
    if (!window.JurisBackdrop && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        fecharModalTese();
    }
};

function abrirModalTese(topicoId, index) {
    _autoTeseRequestId++; // Invalida qualquer requisição anterior pendurada
    _restaurarEstadoBotaoAutoTese();

    _ideiaContextoTese = { topicoId, index };
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico || !topico.anotacoes[index]) return;

    const anotacao = topico.anotacoes[index];
    
    document.getElementById('tese-ideia-num').textContent = index + 1;
    
    const textarea = document.getElementById('input-texto-tese');
    textarea.value = anotacao.tese || '';
    
    _aplicarVisualBotaoTese(anotacao.teseClassificacao || 'neutro');
    
    const modalTese = document.getElementById('modal-editar-tese');
    if (modalTese) modalTese.style.display = 'flex';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'editar-tese',
            backdropEl: '#editar-tese-backdrop',
            modalEl: modalTese,
            initialFocus: () => {
                textarea.focus();
                textarea.setSelectionRange(textarea.value.length, textarea.value.length);
                return textarea;
            },
            onClose: (ctx) => fecharModalTese(ctx)
        });
    } else {
        const bk = document.getElementById('editar-tese-backdrop');
        if (bk) bk.style.display = 'block';
        setTimeout(() => {
            textarea.focus();
            textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        }, 50);
    }
}

function fecharModalTese(ctx = {}) {
    _autoTeseRequestId++; // Invalida imediatamente qualquer Promise da IA em voo
    _restaurarEstadoBotaoAutoTese();

    const modalTese = document.getElementById('modal-editar-tese');
    if (modalTese) modalTese.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('editar-tese', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
    } else {
        const bk = document.getElementById('editar-tese-backdrop');
        if (bk) bk.style.display = 'none';
    }
    _ideiaContextoTese = null;
}

function salvarTese() {
    if (!_ideiaContextoTese) return;
    _autoTeseRequestId++; // Cancela respostas tardias caso o usuário salve manualmente antes da IA responder

    const topico = topicos.find(t => t.id === _ideiaContextoTese.topicoId);
    if (!topico || !topico.anotacoes[_ideiaContextoTese.index]) {
        fecharModalTese();
        return;
    }

    const CHAVE_SEM_TESE = window.ThesisGuard ? ThesisGuard.CHAVE_SEM_TESE : 'Óbice Não Nomeado';
    const ctxAntes = window.ThesisGuard ? ThesisGuard.capturarEstadoAntes(topico) : null;
    const idxAlvo = _ideiaContextoTese.index;
    const cardAlvo = topico.anotacoes[idxAlvo];
    const chaveAntiga = window.ThesisGuard
        ? ThesisGuard.obterChaveTese(cardAlvo)
        : ((cardAlvo.tese && cardAlvo.tese.trim()) || CHAVE_SEM_TESE);

    const textoTese = document.getElementById('input-texto-tese').value.trim();
    const btnClass = document.getElementById('btn-classificacao-tese');
    const classificacao = (btnClass && btnClass.dataset.classificacao) ? btnClass.dataset.classificacao : 'neutro';

    const indicesBlocoContiguo = [idxAlvo];
    if (chaveAntiga !== CHAVE_SEM_TESE) {
        for (let i = idxAlvo - 1; i >= 0; i--) {
            const item = topico.anotacoes[i];
            if (item && item.tipo && item.tipo.startsWith('checkpoint')) continue;
            if ((window.ThesisGuard ? ThesisGuard.obterChaveTese(item) : ((item.tese || '').trim() || CHAVE_SEM_TESE)) === chaveAntiga) {
                indicesBlocoContiguo.push(i);
            } else break;
        }
        for (let i = idxAlvo + 1; i < topico.anotacoes.length; i++) {
            const item = topico.anotacoes[i];
            if (item && item.tipo && item.tipo.startsWith('checkpoint')) continue;
            if ((window.ThesisGuard ? ThesisGuard.obterChaveTese(item) : ((item.tese || '').trim() || CHAVE_SEM_TESE)) === chaveAntiga) {
                indicesBlocoContiguo.push(i);
            } else break;
        }
    }

    indicesBlocoContiguo.forEach(i => {
        if (textoTese === '') {
            delete topico.anotacoes[i].tese;
            delete topico.anotacoes[i].teseClassificacao;
        } else {
            topico.anotacoes[i].tese = textoTese;
            topico.anotacoes[i].teseClassificacao = classificacao;
        }
    });

    const chaveNova = window.ThesisGuard
        ? ThesisGuard.obterChaveTese(cardAlvo)
        : (textoTese || CHAVE_SEM_TESE);

    fecharModalTese({ restoreFocus: false });

    let abriuDialogoHomonima = false;
    if (textoTese !== '' && chaveAntiga !== chaveNova && topico.diretrizesPorObice && Array.isArray(topico.diretrizesPorObice[chaveAntiga]) && topico.diretrizesPorObice[chaveAntiga].length > 0) {
        const ancorasRestantes = window.ThesisGuard ? ThesisGuard.mapearTesesAncoradas(topico) : new Map();

        if (!ancorasRestantes.has(chaveAntiga)) {
            if (!Array.isArray(topico.diretrizesPorObice[chaveNova])) {
                topico.diretrizesPorObice[chaveNova] = [];
            }
            if (window.ThesisGuard) {
                ThesisGuard.mesclarNosComSeguranca(
                    topico.diretrizesPorObice[chaveNova],
                    topico.diretrizesPorObice[chaveAntiga]
                );
            } else {
                topico.diretrizesPorObice[chaveNova].push(...topico.diretrizesPorObice[chaveAntiga]);
            }
            delete topico.diretrizesPorObice[chaveAntiga];
        } else if (window.ThesisGuard) {
            abriuDialogoHomonima = ThesisGuard.perguntarDestinoRenomeacaoHomonima(topico, chaveAntiga, chaveNova, ctxAntes);
        }
    }

    renderizarTopicos();
    exibirToast(textoTese ? 'Tese recursal atualizada com sucesso!' : 'Tese removida.', 'sucesso');

    if (!abriuDialogoHomonima && window.ThesisGuard) {
        ThesisGuard.verificarAposMutacao(topico, ctxAntes);
    }
    salvarBackupAutomatico();
}

/* --- MODAL DE SMART MOVE (REORDENAÇÃO INTELIGENTE — AI) --- */
let _smartMoveCtx = null;

// Registro declarativo único: ai_interaction-tools.js carrega antes de ai_annotation-actions.js em ai_index.html
if (window.IdeaGroupPicker && typeof window.IdeaGroupPicker.registrarContexto === 'function') {
    window.IdeaGroupPicker.registrarContexto('smartMove', {
        pickerId: 'agrupamento-picker-smart-move',
        inputId: 'input-ideia-smart-move',
        listId: 'idea-circles-smart-move',
        radioName: 'smart_move_tipo'
    });
}

function toggleSmartMoveInput() {
    const radioChecked = document.querySelector('input[name="smart_move_tipo"]:checked');
    const isAgrupar = Boolean(radioChecked && radioChecked.value === 'agrupar');
    const radioAgrupar = document.querySelector('input[name="smart_move_tipo"][value="agrupar"]');
    const semOutroGrupo = Boolean(radioAgrupar && radioAgrupar.disabled);

    const novaBox = document.getElementById('smart-move-nova-box');
    const inputNovaPos = document.getElementById('input-smart-move-destino');
    const inputIdeia = document.getElementById('input-ideia-smart-move');
    const pickerLabel = document.getElementById('smart-move-picker-label');
    const agruparSection = document.getElementById('smart-move-agrupar-section');

    // Mantém #smart-move-nova-box visível (zero layout shift), alternando apenas estado ativo/inativo
    if (novaBox) novaBox.classList.toggle('is-inactive', isAgrupar);
    if (inputNovaPos) {
        inputNovaPos.disabled = isAgrupar;
        if (isAgrupar) inputNovaPos.value = '';
    }

    if (!isAgrupar && inputIdeia) {
        inputIdeia.value = '';
    }

    if (pickerLabel) {
        if (semOutroGrupo) {
            pickerLabel.textContent = 'Crie ao menos outra ideia neste tópico para habilitar o agrupamento.';
        } else {
            pickerLabel.textContent = isAgrupar
                ? 'Selecione o grupo de destino ou digite o nº:'
                : 'Clique em um grupo abaixo para agrupar diretamente:';
        }
    }

    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.sincronizarUI('smartMove');
    }

    const pickerEl = document.getElementById('agrupamento-picker-smart-move');
    if (agruparSection && pickerEl) {
        agruparSection.hidden = pickerEl.hidden;
    }
}

function abrirModalSmartMove(topicoId, parentIndex, correlacionadoIndex = null) {
    const topico = topicos.find(t => t.id === topicoId);
    if (!topico || !topico.anotacoes[parentIndex]) return;

    const cardOrigem = topico.anotacoes[parentIndex];
    if (correlacionadoIndex !== null && !cardOrigem.itensCorrelacionados?.[correlacionadoIndex]) return;

    _smartMoveCtx = { topicoId, parentIndex, correlacionadoIndex };

    const validos = window.JurisIndexUtils
        ? window.JurisIndexUtils.obterIndicesReaisValidos(topico.anotacoes)
        : topico.anotacoes.map((_, i) => i);
    const qtdAnexos = Array.isArray(cardOrigem.itensCorrelacionados) ? cardOrigem.itensCorrelacionados.length : 0;
    const ehMestreComAnexos = (correlacionadoIndex === null && qtdAnexos > 0);
    const saiDoArray = (correlacionadoIndex === null && !ehMestreComAnexos);
    const maxPos = Math.max(1, validos.length + (saiDoArray ? 0 : 1));
    const semOutroGrupo = (validos.length <= 1);

    // Aviso de promoção definido antes da exibição do modal (altura estável)
    const noticeEl = document.getElementById('smart-move-promotion-notice');
    if (noticeEl) {
        if (ehMestreComAnexos) {
            const plural = qtdAnexos === 1 ? '1 anexo' : `${qtdAnexos} anexos`;
            noticeEl.textContent = `Atenção: este card é o Mestre de um grupo com ${plural}. Apenas ele será movido e o 1º anexo assumirá seu lugar e sua tese.`;
            noticeEl.hidden = false;
        } else {
            noticeEl.textContent = '';
            noticeEl.hidden = true;
        }
    }

    // Barra cromática do tópico recursal
    const colorBar = document.getElementById('smart-move-topic-color-feedback');
    if (colorBar) {
        colorBar.style.backgroundColor = topico.cor || 'var(--trt-blue)';
        colorBar.style.height = '6px';
    }

    // Reset e configuração de limites dinâmicos
    const inputNovaPos = document.getElementById('input-smart-move-destino');
    const inputIdeia = document.getElementById('input-ideia-smart-move');
    if (inputNovaPos) {
        inputNovaPos.value = '';
        inputNovaPos.max = String(maxPos);
        inputNovaPos.placeholder = maxPos > 1
            ? `Nova Posição (1 a ${maxPos} — opcional)`
            : 'Posição única (1)';
    }
    if (inputIdeia) inputIdeia.value = '';

    const radioNova = document.querySelector('input[name="smart_move_tipo"][value="nova"]');
    const radioAgrupar = document.querySelector('input[name="smart_move_tipo"][value="agrupar"]');
    const labelAgrupar = document.getElementById('smart-move-agrupar-radio-label');

    if (radioNova) radioNova.checked = true;
    if (radioAgrupar) {
        radioAgrupar.checked = false;
        radioAgrupar.disabled = semOutroGrupo;
    }
    if (labelAgrupar) {
        labelAgrupar.classList.toggle('is-disabled', semOutroGrupo);
        labelAgrupar.title = semOutroGrupo
            ? 'Este tópico possui apenas 1 ideia. Crie outra ideia para agrupar.'
            : '';
    }

    const mensagemBloqueio = correlacionadoIndex === null
        ? 'Não é possível agrupar esta ideia a ela mesma.'
        : 'Esta prova já pertence a esta ideia. Arraste o card para mudar a ordem interna.';

    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.renderizar('smartMove', topicoId, {
            indiceBloqueado: parentIndex,
            mensagemBloqueio
        });
    }

    toggleSmartMoveInput();

    const modalSmartMove = document.getElementById('modal-smart-move');
    if (modalSmartMove) modalSmartMove.style.display = 'flex';
    if (window.JurisBackdrop) {
        window.JurisBackdrop.open({
            id: 'smart-move',
            backdropEl: '#smart-move-backdrop',
            modalEl: modalSmartMove,
            // Callback retorna o HTMLElement (compatível com ai_juris-backdrop.js v1.1.1)
            initialFocus: () => modalSmartMove,
            onClose: (ctx) => fecharModalSmartMove(ctx)
        });
    } else {
        const bk = document.getElementById('smart-move-backdrop');
        if (bk) bk.style.display = 'block';
    }
}

function fecharModalSmartMove(ctx = {}) {
    if (window.IdeaGroupPicker) {
        window.IdeaGroupPicker.limpar('smartMove');
    }

    const colorBar = document.getElementById('smart-move-topic-color-feedback');
    if (colorBar) {
        colorBar.style.height = '0';
        colorBar.style.backgroundColor = 'transparent';
    }

    const noticeEl = document.getElementById('smart-move-promotion-notice');
    if (noticeEl) {
        noticeEl.textContent = '';
        noticeEl.hidden = true;
    }

    const inputNovaPos = document.getElementById('input-smart-move-destino');
    if (inputNovaPos) {
        inputNovaPos.value = '';
        inputNovaPos.disabled = false;
    }

    const novaBox = document.getElementById('smart-move-nova-box');
    if (novaBox) novaBox.classList.remove('is-inactive');

    const modalSmartMove = document.getElementById('modal-smart-move');
    if (modalSmartMove) modalSmartMove.style.display = 'none';

    if (window.JurisBackdrop) {
        window.JurisBackdrop.close('smart-move', {
            restoreFocus: !ctx?.force && ctx?.restoreFocus !== false
        });
    } else {
        const bk = document.getElementById('smart-move-backdrop');
        if (bk) bk.style.display = 'none';
    }
    _smartMoveCtx = null;
}

function confirmarSmartMove() {
    if (!_smartMoveCtx) return;
    const topico = topicos.find(t => t.id === _smartMoveCtx.topicoId);
    if (!topico || !topico.anotacoes[_smartMoveCtx.parentIndex]) return;

    const cardOrigem = topico.anotacoes[_smartMoveCtx.parentIndex];
    if (_smartMoveCtx.correlacionadoIndex !== null && !cardOrigem.itensCorrelacionados?.[_smartMoveCtx.correlacionadoIndex]) return;

    const radioChecked = document.querySelector('input[name="smart_move_tipo"]:checked');
    const isNova = !radioChecked || radioChecked.value === 'nova';
    const validos = window.JurisIndexUtils
        ? window.JurisIndexUtils.obterIndicesReaisValidos(topico.anotacoes)
        : topico.anotacoes.map((_, i) => i);
    const saiDoArray = _smartMoveCtx.correlacionadoIndex === null && !(cardOrigem.itensCorrelacionados?.length > 0);
    const maxPos = Math.max(1, validos.length + (saiDoArray ? 0 : 1));

    let destinoVisual = null;
    let destinoIdx = null;

    // 1. Validação baseada estritamente nas ideias visuais válidas (ignorando checkpoints)
    if (!isNova) {
        if (validos.length <= 1) {
            return exibirToast('Não há outro grupo de ideias neste tópico para agrupar.', 'aviso');
        }

        const inputIdeia = document.getElementById('input-ideia-smart-move');
        const badInput = Boolean(inputIdeia?.validity?.badInput);
        const res = window.IdeaGroupPicker
            ? window.IdeaGroupPicker.resolverIndiceParaTopico(_smartMoveCtx.topicoId, inputIdeia ? inputIdeia.value : '', badInput)
            : window.JurisIndexUtils.resolverIndiceAgrupamento(topico.anotacoes, inputIdeia ? inputIdeia.value : '', badInput);

        if (!res.valido) {
            exibirToast(`Selecione um círculo numerado ou informe um número inteiro entre 1 e ${res.total}.`, 'erro');
            const primeiroCirculo = document.querySelector('#idea-circles-smart-move .idea-circle-btn:not(.is-origin-disabled)');
            if (primeiroCirculo) primeiroCirculo.focus({ preventScroll: true });
            else if (inputIdeia) inputIdeia.focus();
            return;
        }

        destinoIdx = res.realIndex;
        if (destinoIdx === _smartMoveCtx.parentIndex) {
            const msgMesmoGrupo = _smartMoveCtx.correlacionadoIndex === null
                ? 'Não é possível agrupar esta ideia a ela mesma.'
                : 'Esta prova já pertence a esta ideia. Arraste o card para mudar a ordem interna.';
            return exibirToast(msgMesmoGrupo, 'erro');
        }
    } else {
        const inputNovaPos = document.getElementById('input-smart-move-destino');
        const badInput = Boolean(inputNovaPos?.validity?.badInput);
        const rawPos = inputNovaPos ? inputNovaPos.value.trim() : '';

        if (badInput || rawPos !== '') {
            if (badInput || !/^[1-9]\d*$/.test(rawPos)) {
                return exibirToast('Informe um número inteiro válido para a nova posição.', 'erro');
            }
            const destinoVal = Number(rawPos);
            if (!Number.isSafeInteger(destinoVal) || destinoVal > maxPos) {
                return exibirToast(`Posição inválida. Escolha entre 1 e ${maxPos}.`, 'erro');
            }
            destinoVisual = destinoVal;
        }
    }

    // 2. Extração da Prova da sua Origem Original (Operação Isolada)
    const ctxAntes = window.ThesisGuard ? ThesisGuard.capturarEstadoAntes(topico) : null;
    const vicioOrigem = cardOrigem.vicio || topico.tipoObice || topico.vicio || null;
    let itemMovido;
    let arrayReduziu = false;

    if (_smartMoveCtx.correlacionadoIndex !== null) {
        itemMovido = topico.anotacoes[_smartMoveCtx.parentIndex].itensCorrelacionados.splice(_smartMoveCtx.correlacionadoIndex, 1)[0];
        _limparMetadadosDeTese(itemMovido);
    } else {
        if (cardOrigem.itensCorrelacionados && cardOrigem.itensCorrelacionados.length > 0) {
            const { novoMainCard, mestreExtraido } = _extrairMestrePromovendoAnexo(cardOrigem);
            itemMovido = mestreExtraido;
            topico.anotacoes[_smartMoveCtx.parentIndex] = novoMainCard;
            arrayReduziu = false;
        } else {
            itemMovido = topico.anotacoes.splice(_smartMoveCtx.parentIndex, 1)[0];
            arrayReduziu = true;
        }
    }

    // Compensação de índice real quando o array encolheu (para o modo Agrupar)
    if (arrayReduziu && _smartMoveCtx.correlacionadoIndex === null && !isNova && destinoIdx > _smartMoveCtx.parentIndex) {
        destinoIdx--;
    }

    // 3. Inserção no Destino Final respeitando fronteiras de Checkpoint e metadados do AI
    if (isNova) {
        if (!itemMovido.itensCorrelacionados) itemMovido.itensCorrelacionados = [];
        if (!itemMovido.subAnotacoes) itemMovido.subAnotacoes = [];
        if (!itemMovido.vicio && vicioOrigem) itemMovido.vicio = vicioOrigem;

        const validosAposExtracao = window.JurisIndexUtils
            ? window.JurisIndexUtils.obterIndicesReaisValidos(topico.anotacoes)
            : topico.anotacoes.map((_, i) => i);
        const idxSaida = topico.anotacoes.findIndex(a => a && a.tipo === 'checkpoint_saida');
        const posFinalSegura = idxSaida !== -1 ? idxSaida : topico.anotacoes.length;

        if (destinoVisual !== null) {
            const realInsertIdx = (destinoVisual <= validosAposExtracao.length)
                ? validosAposExtracao[destinoVisual - 1]
                : posFinalSegura;
            topico.anotacoes.splice(realInsertIdx, 0, itemMovido);
            const posConfirmada = window.JurisIndexUtils
                ? window.JurisIndexUtils.realParaVisual(topico.anotacoes, realInsertIdx)
                : (realInsertIdx + 1);
            exibirToast(`Prova transformada em Nova Ideia na posição ${posConfirmada}.`, 'sucesso');
        } else {
            topico.anotacoes.splice(posFinalSegura, 0, itemMovido);
            exibirToast('Prova transformada em Nova Ideia no final.', 'sucesso');
        }
    } else {
        const cardDestino = topico.anotacoes[destinoIdx];
        if (!cardDestino.itensCorrelacionados) cardDestino.itensCorrelacionados = [];
        _limparMetadadosDeTese(itemMovido);
        cardDestino.itensCorrelacionados.push(itemMovido);
        const numVisualDestino = window.JurisIndexUtils
            ? window.JurisIndexUtils.realParaVisual(topico.anotacoes, destinoIdx)
            : (destinoIdx + 1);
        exibirToast(`Prova agrupada à Ideia ${numVisualDestino}.`, 'sucesso');
    }

    // Fecha o modal ANTES do ThesisGuard para evitar colisão de pilha caso abra o diálogo de redirecionamento
    fecharModalSmartMove({ restoreFocus: false });
    renderizarTopicos();
    if (window.ThesisGuard) ThesisGuard.verificarAposMutacao(topico, ctxAntes);
    salvarBackupAutomatico();
    if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
}

/* --- TEMA E DRAG & DROP --- */
window.toggleSubmenuTemas = function() {
    const submenu = document.getElementById('submenu-temas');
    submenu.style.display = submenu.style.display === 'none' ? 'flex' : 'none';
};

window.DnDManager = {
    draggedItem: null,

    dragStart: function(event, topicoId, parentIndex, cIdx) {
        event.stopPropagation(); // CRÍTICO: Isola o evento de Bubbling do DOM
        this.draggedItem = { topicoId, parentIndex, cIdx };
        
        // Aplica o feedback visual no container correspondente
        const wrapper = cIdx === 'main' 
            ? event.currentTarget.closest('.main-card-wrapper')
            : event.currentTarget.closest('.correlated-item-wrapper');
            
        if (wrapper) wrapper.classList.add('dragging'); 
        
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', ''); // Necessário p/ Firefox
    },

    dragOver: function(event) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
    },

    dragEnter: function(event) {
        event.preventDefault();
        event.stopPropagation(); // Bloqueia Bubbling
        const wrapper = event.currentTarget.closest('.correlated-item-wrapper') || event.currentTarget.closest('.main-card-wrapper');
        if (wrapper) wrapper.classList.add('drag-over');
    },

    dragLeave: function(event) {
        event.stopPropagation(); // Bloqueia Bubbling
        const wrapper = event.currentTarget.closest('.correlated-item-wrapper') || event.currentTarget.closest('.main-card-wrapper');
        if (!wrapper) return;
        // Evita o efeito pisca-pisca caso o mouse passe por elementos internos
        if (!wrapper.contains(event.relatedTarget)) {
            wrapper.classList.remove('drag-over');
        }
    },

    dragEnd: function(event) {
        event.currentTarget.classList.remove('dragging');
        document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
    },

    drop: function(event, targetTopicoId, targetParentIndex, targetCIdx) {
        event.preventDefault();
        event.stopPropagation(); // CRÍTICO: Bloqueia acionamento de áreas parentais

        const wrapper = event.currentTarget.closest('.correlated-item-wrapper') || event.currentTarget.closest('.main-card-wrapper');
        if (wrapper) wrapper.classList.remove('drag-over');

        const src = this.draggedItem;
        if (!src || src.topicoId !== targetTopicoId || src.parentIndex !== targetParentIndex) {
            exibirToast('Só é possível reordenar itens dentro do mesmo agrupamento.', 'aviso');
            return;
        }
        if (src.cIdx === targetCIdx) return; // Nenhuma movimentação real

        const topico = topicos.find(t => t.id === targetTopicoId);
        const cardOriginal = topico.anotacoes[targetParentIndex];
        
        if (targetCIdx === 'main' && src.cIdx !== null && src.cIdx !== 'main') {
            // FLUXO 1: PROMOVER FILHO A MESTRE (Arrastar de baixo para cima)
            const estadoClonado = structuredClone(cardOriginal);
            const itemArrastado = estadoClonado.itensCorrelacionados.splice(src.cIdx, 1)[0];

            const oldMain = structuredClone(estadoClonado);
            oldMain.itensCorrelacionados = [];
            _limparMetadadosDeTese(oldMain);

            estadoClonado.itensCorrelacionados.unshift(oldMain);

            itemArrastado.itensCorrelacionados = estadoClonado.itensCorrelacionados;
            _transferirMetadadosDeTese(estadoClonado, itemArrastado);

            topico.anotacoes[targetParentIndex] = itemArrastado;
            exibirToast('Prova promovida a Card Principal!', 'sucesso');

        } else if (src.cIdx === 'main' && targetCIdx !== 'main' && targetCIdx !== null) {
            // FLUXO 2: REBAIXAR MESTRE A FILHO (Arrastar mestre para baixo)
            const estadoClonado = structuredClone(cardOriginal);
            const novoMestre = estadoClonado.itensCorrelacionados.splice(targetCIdx, 1)[0];

            const oldMain = structuredClone(estadoClonado);
            oldMain.itensCorrelacionados = [];
            _limparMetadadosDeTese(oldMain);

            novoMestre.itensCorrelacionados = estadoClonado.itensCorrelacionados;
            _transferirMetadadosDeTese(estadoClonado, novoMestre);

            novoMestre.itensCorrelacionados.splice(targetCIdx, 0, oldMain);

            topico.anotacoes[targetParentIndex] = novoMestre;
            exibirToast('Card Mestre substituído!', 'sucesso');
            
        } else {
            // FLUXO 3: REORDENAÇÃO ENTRE FILHOS
            const grupo = cardOriginal.itensCorrelacionados;
            const [itemMovido] = grupo.splice(src.cIdx, 1);
            grupo.splice(targetCIdx, 0, itemMovido);
            exibirToast('Ordem atualizada!', 'sucesso');
        }

        renderizarTopicos();
        salvarBackupAutomatico();
        if (window.sincronizarHighlightsGerais) window.sincronizarHighlightsGerais();
    }
};

function exibirTooltipRapido(intencao, event) {
    // Encapsulado para não poluir o namespace global
    const RESUMOS_IA = {
        'premissa': { titulo: 'Premissa Lógica', texto: 'A IA usará isso como verdade absoluta para deduzir o caso.' },
        'comando': { titulo: 'Comando Direto', texto: 'A IA obedecerá a esta ordem exata na hora de redigir.' },
        'texto': { titulo: 'Texto Fixo', texto: 'A IA fará um "copia e cola" desta redação na minuta.' },
        'nota': { titulo: 'Nota Oculta', texto: 'A IA NÃO lerá isso. É apenas um lembrete para você.' },
        'veredito': { titulo: 'Veredito / Conclusão', texto: 'Força a IA a concluir a admissibilidade do agravo com este desfecho.' },
        'fundamentacao': { titulo: 'Lei Seca', texto: 'A IA utilizará esta norma como lastro jurídico integrado à fundamentação.' },
        'refutacao': { titulo: 'Refutação', texto: 'A IA usará este argumento para rebater frontalmente a tese ou óbice analisado.' },
        'preliminar': { titulo: 'Filtro / Prejudicial', texto: 'A IA redigirá este ponto logicamente antes dos demais pressupostos.' },
        'jurisprudencia': { titulo: 'Jurisprudência Exata', texto: 'A IA preservará integralmente o teor literal citado com liberdade de transição.' },
        'degravacao': { titulo: 'Degravação Curada', texto: 'A IA preservará literalmente a transcrição curada com liberdade de transição.' }
    };

    const dados = RESUMOS_IA[intencao];
    if (!dados) return;

    const tooltip = document.getElementById('quick-intent-tooltip');
    tooltip.innerHTML = `<strong>${dados.titulo}</strong>${dados.texto}`;

    // Posicionamento Anti-Race-Condition: Bloqueia display antes de medir
    tooltip.classList.remove('visible');
    tooltip.style.display = 'block';

    let x = event.clientX + 15;
    let y = event.clientY + 15;
    const rect = tooltip.getBoundingClientRect();

    if (x + rect.width > window.innerWidth) x = event.clientX - rect.width - 15;
    if (y + rect.height > window.innerHeight) y = event.clientY - rect.height - 15;

    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;

    // Dispara a animação apenas no próximo frame
    requestAnimationFrame(() => {
        tooltip.classList.add('visible');
    });

    clearTimeout(tooltip._timer);
    tooltip._timer = setTimeout(() => fecharTooltipRapido(), 4500);
}

function fecharTooltipRapido() {
    const tooltip = document.getElementById('quick-intent-tooltip');
    if (tooltip && tooltip.classList.contains('visible')) {
        tooltip.classList.remove('visible');
        setTimeout(() => { tooltip.style.display = 'none'; }, 200);
    }
}

// window.SubDnDManager removido na refatoração de limpeza

/*
 * ed_juris-editor.js
 * JurisEditor — Motor de edição visual (WYSIWYG) multi-instância e conversão bidirecional (Módulo Embargos)
 * Formato interno de armazenamento (o que vai para o banco/JSON):
 *   **negrito**, *itálico*, [[u]]sublinhado[[/u]], [[size:1]]...[[/size]], [[size:2]]...[[/size]]
 * Esse formato é 100% texto puro (sem "<" ou ">"), compatível com o
 * pipeline de sanitização já existente (JurisUtils.limparTextoPDF).
 */
window.JurisEditor = (function () {
    'use strict';

    const DEFAULT_EDITOR_ID = 'edit-text-input';
    const _boundEditors = new WeakSet();
    const _lastRanges = new WeakMap();
    let _selectionListenerBound = false;

    function _resolverEl(targetRef) {
        if (!targetRef) return document.getElementById(DEFAULT_EDITOR_ID);
        if (targetRef instanceof HTMLElement) return targetRef;
        if (typeof targetRef === 'string') return document.getElementById(targetRef);
        return document.getElementById(DEFAULT_EDITOR_ID);
    }

    function _limparEscapeMd(str) {
        return window.JurisUtils?.limparEscapeMarkdown
            ? window.JurisUtils.limparEscapeMarkdown(str)
            : String(str || '');
    }

    function _salvarSelecaoSeContida(el) {
        if (!el || !el.isConnected) return;
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;
        const range = sel.getRangeAt(0);
        if (el.contains(range.commonAncestorContainer)) {
            _lastRanges.set(el, range.cloneRange());
        }
    }

    function _garantirSelecaoNoEditor(el, exigirNaoColapsada = false) {
        const sel = window.getSelection();
        if (!sel) return null;

        let range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        if (!range || !el.contains(range.commonAncestorContainer)) {
            const salvo = _lastRanges.get(el);
            if (salvo && el.contains(salvo.commonAncestorContainer)) {
                el.focus();
                sel.removeAllRanges();
                sel.addRange(salvo.cloneRange());
                range = sel.getRangeAt(0);
            } else {
                if (exigirNaoColapsada) return null;
                el.focus();
                range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
                if (!range || !el.contains(range.commonAncestorContainer)) return null;
            }
        }

        if (exigirNaoColapsada && range.collapsed) return null;
        return range;
    }

    function _garantirListenerGlobalSelecao() {
        if (_selectionListenerBound) return;
        _selectionListenerBound = true;
        document.addEventListener('selectionchange', () => {
            const sel = window.getSelection();
            if (!sel || !sel.rangeCount) return;
            const node = sel.getRangeAt(0).commonAncestorContainer;
            const host = node.nodeType === Node.ELEMENT_NODE
                ? node.closest('[contenteditable="true"]')
                : node.parentElement?.closest('[contenteditable="true"]');
            if (host && _boundEditors.has(host)) {
                _lastRanges.set(host, sel.getRangeAt(0).cloneRange());
            }
        });
    }

    /* ---------- Ciclo de vida ---------- */

    function init() {
        bind(DEFAULT_EDITOR_ID);
    }

    function bind(targetRef) {
        const el = _resolverEl(targetRef);
        if (!el) return null;

        _garantirListenerGlobalSelecao();

        if (_boundEditors.has(el)) {
            _atualizarEstadoVazio(el);
            return el;
        }

        el.addEventListener('input', () => _atualizarEstadoVazio(el));
        el.addEventListener('keyup', () => _salvarSelecaoSeContida(el));
        el.addEventListener('mouseup', () => _salvarSelecaoSeContida(el));
        el.addEventListener('paste', (e) => _interceptarColagem(e, el));
        el.addEventListener('keydown', (e) => _atalhosTeclado(e, el));

        _boundEditors.add(el);
        _atualizarEstadoVazio(el);
        return el;
    }

    function _atualizarEstadoVazio(targetRef) {
        const el = _resolverEl(targetRef);
        if (!el) return;
        if (el.innerText.trim() === '') {
            el.innerHTML = '';
            el.classList.add('is-empty');
        } else {
            el.classList.remove('is-empty');
        }
    }

    function _atalhosTeclado(e, el) {
        if (!(e.ctrlKey || e.metaKey)) return;
        const k = e.key.toLowerCase();
        if (k === 'b') { e.preventDefault(); formatar('bold', el); }
        if (k === 'i') { e.preventDefault(); formatar('italic', el); }
        if (k === 'u') { e.preventDefault(); formatar('underline', el); }
    }

    /* ---------- Formatação ---------- */

    function formatar(comando, targetRef) {
        const el = _resolverEl(targetRef);
        if (!el) return;

        const range = _garantirSelecaoNoEditor(el, false);
        if (!range) return;

        try { document.execCommand('styleWithCSS', false, false); } catch (_) {}
        document.execCommand(comando, false, null);
        _salvarSelecaoSeContida(el);
        el.focus();
        _atualizarEstadoVazio(el);
    }

    function aplicarTamanho(classeTamanho, targetRef) {
        const el = _resolverEl(targetRef);
        if (!el) return;

        const range = _garantirSelecaoNoEditor(el, true);
        if (!range) return;

        const span = document.createElement('span');
        span.className = classeTamanho;

        const ancestorEl = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement;
        const parentSizeSpan = ancestorEl?.closest('span.txt-largo-1, span.txt-largo-2');

        if (parentSizeSpan && el.contains(parentSizeSpan)) {
            // Particiona o span ancestral (de trás para frente) para impedir [[size]] aninhado
            const clsAntiga = parentSizeSpan.classList.contains('txt-largo-2') ? 'txt-largo-2' : 'txt-largo-1';
            const afterRange = document.createRange();
            afterRange.setStart(range.endContainer, range.endOffset);
            afterRange.setEnd(parentSizeSpan, parentSizeSpan.childNodes.length);

            const fragDepois = afterRange.extractContents();
            const fragMeio = range.extractContents();
            fragMeio.querySelectorAll('span.txt-largo-1, span.txt-largo-2').forEach(inner => {
                inner.replaceWith(...inner.childNodes);
            });
            span.appendChild(fragMeio);

            const fragFinal = document.createDocumentFragment();
            if (parentSizeSpan.textContent.length > 0 || parentSizeSpan.querySelector('br')) {
                const spanAntes = document.createElement('span');
                spanAntes.className = clsAntiga;
                while (parentSizeSpan.firstChild) spanAntes.appendChild(parentSizeSpan.firstChild);
                fragFinal.appendChild(spanAntes);
            }
            fragFinal.appendChild(span);
            if (fragDepois.textContent.length > 0 || fragDepois.querySelector('br')) {
                const spanDepois = document.createElement('span');
                spanDepois.className = clsAntiga;
                spanDepois.appendChild(fragDepois);
                fragFinal.appendChild(spanDepois);
            }
            parentSizeSpan.replaceWith(fragFinal);
        } else {
            // Extrai conteúdo e desembrulha tamanhos internos (evita [[size:1]][[size:2]] quebrado)
            const fragment = range.extractContents();
            fragment.querySelectorAll('span.txt-largo-1, span.txt-largo-2').forEach(inner => {
                inner.replaceWith(...inner.childNodes);
            });
            span.appendChild(fragment);
            range.insertNode(span);
        }

        const sel = window.getSelection();
        if (sel) {
            sel.removeAllRanges();
            const novoRange = document.createRange();
            novoRange.selectNodeContents(span);
            sel.addRange(novoRange);
            _lastRanges.set(el, novoRange.cloneRange());
        }

        el.focus();
        _atualizarEstadoVazio(el);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    /* ---------- Colagem externa (Markdown -> Visual) ---------- */

    function _interceptarColagem(e, el) {
        e.preventDefault();
        let texto = (e.originalEvent || e).clipboardData.getData('text/plain');
        texto = _limparEscapeMd(texto);
        const htmlSeguro = markdownParaHtml(texto);
        document.execCommand('insertHTML', false, htmlSeguro);
        _salvarSelecaoSeContida(el);
        _atualizarEstadoVazio(el);
    }

    /* ---------- Normalização Segura via DOMParser Inerte ---------- */

    function _normalizarDOM(html, opcoes = {}) {
        // DOMParser cria documento inerte: nunca dispara onerror nem faz fetch de <img>
        const parsed = new DOMParser().parseFromString(String(html || ''), 'text/html');
        const root = parsed.body;
        if (!root) return '';

        // Remove elementos potencialmente perigosos ou não textuais antes de qualquer travessia
        root.querySelectorAll('script, style, iframe, object, embed, img, svg').forEach(el => el.remove());

        // Achata tabelas e links preservando dados caso existam em HTML externo
        if (opcoes.achatarEstruturasComplexas) {
            root.querySelectorAll('table').forEach(table => {
                const linhas = Array.from(table.querySelectorAll('tr'))
                    .map(tr => Array.from(tr.querySelectorAll('th, td'))
                        .map(cell => (cell.textContent || '').replace(/\s+/g, ' ').trim())
                        .filter(Boolean)
                        .join(' | '))
                    .filter(Boolean);
                const p = parsed.createElement('p');
                p.textContent = linhas.join('\n');
                table.replaceWith(p);
            });

            root.querySelectorAll('a[href]').forEach(a => {
                const texto = (a.textContent || '').trim();
                const href = (a.getAttribute('href') || '').trim();
                const rep = /^https?:\/\//i.test(href) && href !== texto
                    ? `${texto} (${href})`
                    : texto;
                a.replaceWith(parsed.createTextNode(rep));
            });
        }

        // Remove nós inline vazios para impedir marcações órfãs (****, [[u]][[/u]])
        root.querySelectorAll('b, strong, i, em, u').forEach(inlineEl => {
            if (inlineEl.textContent === '' && !inlineEl.querySelector('br')) {
                inlineEl.remove();
            }
        });

        root.querySelectorAll('span').forEach(span => {
            if (span.classList.contains('txt-largo-1') || span.classList.contains('txt-largo-2')) {
                // Achata spans de tamanho aninhados dentro de outro span de tamanho
                if (span.parentElement?.closest('span.txt-largo-1, span.txt-largo-2')) {
                    span.replaceWith(...span.childNodes);
                }
                return;
            }

            const cs = span.style;
            const isBold = cs.fontWeight === 'bold' || cs.fontWeight === 'bolder' || parseInt(cs.fontWeight, 10) >= 600;
            const isItalic = cs.fontStyle === 'italic';
            const isUnderline = (cs.textDecorationLine || cs.textDecoration || '').includes('underline');

            if (isBold || isItalic || isUnderline) {
                let node = parsed.createDocumentFragment();
                while (span.firstChild) node.appendChild(span.firstChild);

                if (isUnderline) { const u = parsed.createElement('u'); u.appendChild(node); node = u; }
                if (isItalic)    { const i = parsed.createElement('i'); i.appendChild(node); node = i; }
                if (isBold)      { const b = parsed.createElement('b'); b.appendChild(node); node = b; }

                span.replaceWith(node);
                return;
            }

            // Desembrulha qualquer span residual sem classe de tamanho para impedir [[/size]] órfão
            span.replaceWith(...span.childNodes);
        });

        return root.innerHTML;
    }

    /* ---------- Conversores: HTML visível <-> formato interno ---------- */

    function _htmlNormalizadoParaMarkdown(htmlNorm) {
        let md = htmlNorm;

        md = md.replace(/<h[1-6][^>]*>/gi, '\n**').replace(/<\/h[1-6]>/gi, '**\n');
        md = md.replace(/<li[^>]*>/gi, '\n- ').replace(/<\/li>/gi, '');
        md = md.replace(/<\/?(ul|ol)[^>]*>/gi, '\n');
        md = md.replace(/<div[^>]*>/gi, '\n').replace(/<\/div>/gi, '');
        md = md.replace(/<p[^>]*>/gi, '\n').replace(/<\/p>/gi, '\n');
        md = md.replace(/<br\s*[\/]?>/gi, '\n');

        md = md.replace(/<span[^>]*class="[^"]*\btxt-largo-1\b[^"]*"[^>]*>/gi, '[[size:1]]');
        md = md.replace(/<span[^>]*class="[^"]*\btxt-largo-2\b[^"]*"[^>]*>/gi, '[[size:2]]');
        md = md.replace(/<\/span>/gi, '[[/size]]');

        md = md.replace(/<(b|strong)[^>]*>/gi, '**').replace(/<\/(b|strong)>/gi, '**');
        md = md.replace(/<(i|em)[^>]*>/gi, '*').replace(/<\/(i|em)>/gi, '*');
        md = md.replace(/<u[^>]*>/gi, '[[u]]').replace(/<\/u>/gi, '[[/u]]');

        md = md.replace(/<[^>]*>/gm, '');

        // Decodifica entidades HTML básicas produzidas por innerHTML (&amp;, &lt;, &gt;, &nbsp;)
        const dec = new DOMParser().parseFromString(md, 'text/html').body?.textContent ?? md;
        return dec
            .replace(/\u00A0/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function htmlParaMarkdown(html) {
        const norm = _normalizarDOM(html, { achatarEstruturasComplexas: false });
        return _htmlNormalizadoParaMarkdown(norm);
    }

    /**
     * Conversor defensivo para HTML vindo de fontes externas (ex.: Firestore / PangeaGAB).
     * Usa DOMParser inerte e achata tabelas/links sem descartar dados.
     */
    function htmlExternoParaMarkdown(html) {
        const norm = _normalizarDOM(html, { achatarEstruturasComplexas: true });
        return _htmlNormalizadoParaMarkdown(norm);
    }

    function markdownParaHtml(md) {
        if (!md) return '';

        let mdLimpo = _limparEscapeMd(md);
        let html = mdLimpo.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        html = html.replace(/\*\*([\s\S]+?)\*\*/g, '<b>$1</b>');
        html = html.replace(/\*([\s\S]+?)\*/g, '<i>$1</i>');
        html = html.replace(/\[\[u\]\]([\s\S]*?)\[\[\/u\]\]/g, '<u>$1</u>');
        html = html.replace(/\[\[size:1\]\]([\s\S]*?)\[\[\/size\]\]/g, '<span class="txt-largo-1">$1</span>');
        html = html.replace(/\[\[size:2\]\]([\s\S]*?)\[\[\/size\]\]/g, '<span class="txt-largo-2">$1</span>');
        html = html.replace(/\n/g, '<br>');

        return html;
    }

    function _bancoParaMarkdownExterno(bancoMd) {
        let md = bancoMd;
        md = md.replace(/\[\[u\]\]/g, '<u>').replace(/\[\[\/u\]\]/g, '</u>');
        md = md.replace(/\[\[size:\d\]\]/g, '').replace(/\[\[\/size\]\]/g, '');
        return md;
    }

    /* ---------- Cópia dupla ---------- */

    async function copiarComo(formato, targetRef) {
        const el = _resolverEl(targetRef);
        if (!el) return;
        const conteudoHtml = el.innerHTML;

        if (formato === 'html') {
            const bancoMd = htmlParaMarkdown(conteudoHtml);
            try {
                await navigator.clipboard.write([
                    new ClipboardItem({
                        'text/html': new Blob([conteudoHtml], { type: 'text/html' }),
                        'text/plain': new Blob([_bancoParaMarkdownExterno(bancoMd)], { type: 'text/plain' })
                    })
                ]);
                window.exibirToast?.('Texto formatado copiado!', 'sucesso');
            } catch (e) {
                window.exibirToast?.('Não foi possível copiar o texto formatado.', 'erro');
            }
        } else {
            const md = _bancoParaMarkdownExterno(htmlParaMarkdown(conteudoHtml));
            navigator.clipboard.writeText(md).then(() => {
                window.exibirToast?.('Markdown copiado para IA!', 'sucesso');
            });
        }
    }

    return {
        init,
        bind,
        atualizarEstadoVazio: _atualizarEstadoVazio,
        formatar,
        aplicarTamanho,
        copiarComo,
        htmlParaMarkdown,
        htmlExternoParaMarkdown,
        markdownParaHtml
    };
})();

document.addEventListener('DOMContentLoaded', () => {
    if (window.JurisEditor) JurisEditor.init();
});
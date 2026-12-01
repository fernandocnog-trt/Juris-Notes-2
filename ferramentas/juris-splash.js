/**
 * Juris Notes — Controlador Unificado da Splash Screen dos Módulos (RO, ED, AI)
 * - Progresso real baseado nas etapas do AppBootstrapper (templates + scripts)
 * - Pacing suave quando o cache entrega tudo rapidamente (nunca "congela" em 95%)
 * - Bloqueio seguro de foco (inert) durante o carregamento
 * - Tratamento visual de erros críticos preservando #splash-dynamic-text
 */
(function (global) {
    'use strict';

    function createSplashController(options) {
        var opts = options || {};
        var root = document.documentElement;
        var splash = document.getElementById('juris-splash');
        var bar = splash ? splash.querySelector('.splash-progress-bar') : null;
        var sloganEl = document.getElementById('splash-dynamic-text');
        var errorActions = splash ? splash.querySelector('.splash-error-actions') : null;

        var reducedMotion = !!(
            global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches
        );

        var FONT_CAP_MS = typeof opts.fontCapMs === 'number' ? opts.fontCapMs : 420;
        var MIN_TIME_MS = reducedMotion
            ? 350
            : (typeof opts.minTimeMs === 'number' ? opts.minTimeMs : 2400);

        var totalSteps = 1;
        var completedSteps = 0;
        var currentVisualRatio = 0;
        var isPlaying = false;
        var playStartedAt = 0;
        var hasFailed = false;
        var isFinishing = false;
        var isDismissed = false;
        var isCleaned = false;

        /* Bloqueia navegação via Tab nos elementos do painel enquanto o boot não termina */
        var protectedAreas = Array.prototype.slice.call(
            document.querySelectorAll('.sidebar, .main-content')
        );

        function setAreasInert(state) {
            for (var i = 0; i < protectedAreas.length; i++) {
                try {
                    protectedAreas[i].inert = state;
                } catch (e) {}
            }
        }

        if (!splash) {
            return {
                setTotalSteps: function () {},
                advance: function () {},
                finish: function () { return Promise.resolve(); },
                fail: function () {}
            };
        }

        setAreasInert(true);

        /* Aguarda a fonte Playfair Display (com teto de 420ms) em PARALELO ao download dos scripts */
        var fontLoad = (document.fonts && typeof document.fonts.load === 'function')
            ? document.fonts.load('700 1em "Playfair Display"').catch(function () {})
            : Promise.resolve();

        var fontGate = Promise.race([
            fontLoad,
            new Promise(function (resolve) { setTimeout(resolve, FONT_CAP_MS); })
        ]);

        var playReadyPromise = fontGate.then(function () {
            return new Promise(function (resolve) {
                requestAnimationFrame(function () {
                    requestAnimationFrame(function () {
                        isPlaying = true;
                        playStartedAt = Date.now();
                        root.classList.add('splash-play');
                        syncBarDuringBoot();
                        resolve();
                    });
                });
            });
        });

        function applyBarScale(ratio, durationMs, easing) {
            if (!bar || hasFailed) return;
            var clamped = Math.max(currentVisualRatio, Math.min(1, ratio));
            currentVisualRatio = clamped;

            if (reducedMotion) {
                bar.style.transition = 'none';
                bar.style.transform = 'scaleX(' + clamped + ')';
                return;
            }

            if (typeof durationMs === 'number') {
                bar.style.transition = 'transform ' + durationMs + 'ms ' + (easing || 'cubic-bezier(0.22, 1, 0.36, 1)');
            }
            bar.style.transform = 'scaleX(' + clamped + ')';
        }

        function syncBarDuringBoot() {
            if (!isPlaying || isFinishing || hasFailed) return;
            /* Reserva os últimos 12% para a conclusão real após inicialização completa */
            var realRatio = (completedSteps / Math.max(1, totalSteps)) * 0.88;
            /* Piso visual inicial suave (12%) para dar feedback imediato assim que a barra aparece */
            var target = Math.max(0.12, realRatio);
            applyBarScale(target, 380, 'cubic-bezier(0.22, 1, 0.36, 1)');
        }

        function setTotalSteps(count) {
            totalSteps = Math.max(1, Number(count) || 1);
        }

        function advance(increment) {
            completedSteps += (typeof increment === 'number' ? increment : 1);
            if (completedSteps > totalSteps) completedSteps = totalSteps;
            syncBarDuringBoot();
        }

        function dismiss() {
            if (isDismissed || hasFailed) return Promise.resolve();
            isDismissed = true;

            return new Promise(function (resolve) {
                setAreasInert(false);
                splash.classList.add('is-hidden');

                function cleanup() {
                    if (isCleaned) return;
                    isCleaned = true;
                    splash.removeEventListener('transitionend', onTransitionEnd);
                    if (splash.parentNode) splash.remove();
                    resolve();
                }

                function onTransitionEnd(event) {
                    if (event.target === splash && event.propertyName === 'opacity') {
                        cleanup();
                    }
                }

                splash.addEventListener('transitionend', onTransitionEnd);
                setTimeout(cleanup, reducedMotion ? 220 : 650);
            });
        }

        function finish() {
            if (isFinishing || hasFailed) return Promise.resolve();
            isFinishing = true;

            return playReadyPromise.then(function () {
                if (hasFailed) return;

                var elapsed = Date.now() - playStartedAt;
                var remaining = Math.max(0, MIN_TIME_MS - elapsed);

                if (reducedMotion || !bar) {
                    applyBarScale(1, 0);
                    return new Promise(function (resolve) {
                        setTimeout(function () { dismiss().then(resolve); }, remaining);
                    });
                }

                /* Se o boot veio do cache e ainda resta tempo mínimo, desliza suavemente
                   em uma única curva contínua até 100% (sem ficar parada esperando) */
                var finalGlideMs = Math.max(260, remaining);

                return new Promise(function (resolve) {
                    var done = false;

                    function proceed() {
                        if (done || hasFailed) return;
                        done = true;
                        bar.removeEventListener('transitionend', onBarEnd);
                        dismiss().then(resolve);
                    }

                    function onBarEnd(event) {
                        if (event.target === bar && event.propertyName === 'transform') {
                            proceed();
                        }
                    }

                    bar.addEventListener('transitionend', onBarEnd);

                    /* Garante um frame entre a última atualização de boot e o deslizamento final */
                    requestAnimationFrame(function () {
                        applyBarScale(1, finalGlideMs, 'cubic-bezier(0.25, 1, 0.5, 1)');
                    });

                    setTimeout(proceed, finalGlideMs + 120);
                });
            });
        }

        function fail(message) {
            hasFailed = true;
            root.classList.add('splash-play');
            splash.classList.remove('is-hidden');
            splash.classList.add('is-error');
            splash.setAttribute('role', 'alert');

            if (sloganEl) {
                sloganEl.textContent = message || 'Erro ao carregar o sistema. Verifique o Console (F12).';
            }
            if (errorActions) {
                errorActions.hidden = false;
            }
            /* Mantém as áreas do painel bloqueadas se o boot falhou, mas os botões de ação dentro da splash ficam ativos */
        }

        return {
            setTotalSteps: setTotalSteps,
            advance: advance,
            finish: finish,
            fail: fail
        };
    }

    global.JurisSplash = {
        init: createSplashController
    };
})(window);
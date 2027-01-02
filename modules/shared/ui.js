/* The built-in modules' drawing: notices in the corner and one full-screen
 * overlay (a menu or the PIN pad). No innerHTML, no <style> element and no style
 * attribute (only the CSSOM), so it works under YouTube's Trusted Types / CSP;
 * sizes are in vh so 720p TVs scale.
 *
 * What a child is meant to read is drawn with the "buddy": an alarm clock
 * with a face, whose rim is the time left (a module can bring its own figure).
 * It is SVG shapes only, since a TV may have no emoji font. Movement uses
 * element.animate() where there is one (there are no @keyframes without a
 * <style>); without it everything is still there, just still.
 */
(function (ST) {
    'use strict';

    var PIN_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✕'];

    var SVG = 'http://www.w3.org/2000/svg';
    var RIM = 2 * Math.PI * 43;     // the length of the buddy's rim, in its own units
    var INK = '#2a2545';
    var FILL_MS = 500;              // how long a new part of the progress bar bounces
    // tone -> [rim, bells and border; the used-up part of the rim]
    var TONES = {
        calm: ['#2f8fff', '#d3e8ff'],
        soon: ['#ff9a1f', '#ffe6c2'],
        last: ['#ff4f6d', '#ffd5dc'],
        wind: ['#8f6bff', '#e2d9ff'],
        rest: ['#17b890', '#cbf2e7'],
        night: ['#7f8cff', '#d9ddff']
    };
    // mood -> the face: [tag, attributes] in drawing order.
    var EYE = { fill: INK };
    var SHINE = { fill: '#fff' };
    var LINE = { fill: 'none', stroke: INK, 'stroke-width': 3.6, 'stroke-linecap': 'round' };
    var Z = { fill: 'none', stroke: '#c9ceff', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
    function shape(tag, base, more) {
        var a = {};
        var k;
        for (k in base) a[k] = base[k];
        for (k in more) a[k] = more[k];
        return [tag, a];
    }
    var MOODS = {
        happy: [
            shape('ellipse', EYE, { cx: 38, cy: 46, rx: 4.6, ry: 6.2 }), shape('ellipse', EYE, { cx: 62, cy: 46, rx: 4.6, ry: 6.2 }),
            shape('circle', SHINE, { cx: 39.6, cy: 43.6, r: 1.7 }), shape('circle', SHINE, { cx: 63.6, cy: 43.6, r: 1.7 }),
            shape('path', LINE, { d: 'M37 59 Q50 73 63 59' })
        ],
        // The last minute: wide eyes, raised brows, an "oh!".
        hurry: [
            shape('ellipse', EYE, { cx: 38, cy: 47, rx: 5.4, ry: 7.4 }), shape('ellipse', EYE, { cx: 62, cy: 47, rx: 5.4, ry: 7.4 }),
            shape('circle', SHINE, { cx: 39.8, cy: 44, r: 2.1 }), shape('circle', SHINE, { cx: 63.8, cy: 44, r: 2.1 }),
            shape('path', LINE, { d: 'M31 35 L42 31', 'stroke-width': 3 }), shape('path', LINE, { d: 'M58 31 L69 35', 'stroke-width': 3 }),
            shape('ellipse', EYE, { cx: 50, cy: 66, rx: 4.6, ry: 5.6 })
        ],
        // Finishing the video: eyes half shut.
        sleepy: [
            shape('path', EYE, { d: 'M32.5 46 A5.5 5.5 0 0 0 43.5 46 Z' }), shape('path', EYE, { d: 'M56.5 46 A5.5 5.5 0 0 0 67.5 46 Z' }),
            shape('path', LINE, { d: 'M31.5 46 H44.5', 'stroke-width': 2.6 }), shape('path', LINE, { d: 'M55.5 46 H68.5', 'stroke-width': 2.6 }),
            shape('path', LINE, { d: 'M40 60 Q50 69 60 60' })
        ],
        // Locked: asleep.
        sleep: [
            shape('path', LINE, { d: 'M32 46 Q38 52 44 46' }), shape('path', LINE, { d: 'M56 46 Q62 52 68 46' }),
            shape('ellipse', EYE, { cx: 50, cy: 64, rx: 3.2, ry: 3.8 }),
            shape('path', Z, { d: 'M100 -6 h10 l-10 12 h10', 'stroke-width': 3.2 }),
            shape('path', Z, { d: 'M116 -24 h7 l-7 8.5 h7', 'stroke-width': 2.6 })
        ],
        // Eye break: eyes shut, smiling.
        rest: [
            shape('path', LINE, { d: 'M32 48 Q38 40 44 48' }), shape('path', LINE, { d: 'M56 48 Q62 40 68 48' }),
            shape('path', LINE, { d: 'M39 59 Q50 70 61 59' })
        ]
    };

    // Remote / keyboard key -> what it means on our screens.
    function intent(keyCode) {
        switch (keyCode) {
            case 38: return 'up';
            case 40: return 'down';
            case 37: return 'left';
            case 39: return 'right';
            case 13: return 'ok';
            case 10009: case 27: return 'back';
            case 8: return 'del';
            case 405: return 'yellow';
        }
        if (keyCode >= 48 && keyCode <= 57) return 'd' + (keyCode - 48);
        if (keyCode >= 96 && keyCode <= 105) return 'd' + (keyCode - 96);
        return null;
    }

    // A figure: what the buddy is, besides its face. svg(tag, attrs) makes an
    // element; `parts` are drawn in order into the box -8 -12 116 120, `face`, one of
    // them, gets the mood; tone() and left() are called when those change.
    function alarmClock(svg) {
        // Feet, the knob on top and the two bells take the tone's colour.
        var toned = [
            svg('path', { d: 'M31 90 L23 103 M69 90 L77 103 M50 -6 V4', fill: 'none', 'stroke-width': 7, 'stroke-linecap': 'round' }),
            svg('circle', { cx: 19, cy: 10, r: 11.5 }),
            svg('circle', { cx: 81, cy: 10, r: 11.5 })
        ];
        var body = svg('circle', { cx: 50, cy: 50, r: 47.5, fill: '#fff' });
        var track = svg('circle', { cx: 50, cy: 50, r: 43, fill: 'none', 'stroke-width': 8 });
        var rim = svg('circle', {
            cx: 50, cy: 50, r: 43, fill: 'none', 'stroke-width': 8, 'stroke-linecap': 'round',
            'stroke-dasharray': RIM.toFixed(2), transform: 'rotate(-90 50 50)'
        });
        // One step a second, drawn as one steady movement.
        rim.style.cssText = 'transition:stroke-dashoffset 1s linear,stroke .4s';
        var face = svg('g', {});
        return {
            parts: toned.concat([
                body, track, rim,
                svg('circle', { cx: 50, cy: 50, r: 34.5, fill: '#ffd94d' }),
                svg('circle', { cx: 28, cy: 59, r: 5.5, fill: '#ff8fa3', opacity: .7 }),
                svg('circle', { cx: 72, cy: 59, r: 5.5, fill: '#ff8fa3', opacity: .7 }),
                face
            ]),
            face: face,
            tone: function (color, pale) {
                toned[0].setAttribute('stroke', color);
                toned[1].setAttribute('fill', color);
                toned[2].setAttribute('fill', color);
                rim.style.stroke = color;
                track.setAttribute('stroke', pale);
            },
            left: function (frac) {
                // A rim with nothing left is hidden: its round end would still show as a dot.
                rim.style.strokeDashoffset = (RIM * (1 - frac)).toFixed(2);
                rim.style.opacity = frac > 0 ? '1' : '0';
            }
        };
    }

    // opts: { id: of the element everything hangs on,
    //         layer: how many layers below the topmost one (default 0),
    //         noticeTop: where the notices start, in vh (default 4.4),
    //         figure: the buddy's, see alarmClock (the default) }
    function create(doc, opts) {
        var root = null;
        var notices = null;
        var counter = null;     // the countdown card that is up
        var toastEl = null;
        var toastTimer = null;
        var overlay = null;
        var shown = null;       // JSON of what the overlay shows
        var stepsDone = null;   // how many parts of the last progress bar were filled
        var filledAt = 0;       // when one was added

        function el(tag, css, text) {
            var e = doc.createElement(tag);
            if (css) e.style.cssText = css;
            if (text !== undefined && text !== null) e.textContent = text;
            return e;
        }

        // False while the document has no element to hang on to yet.
        function mount() {
            var parent = doc.body || doc.documentElement;
            if (!parent) return false;
            if (!root) {
                root = el('div', 'position:fixed;left:0;top:0;width:0;height:0;z-index:' + (2147483647 - (opts.layer || 0)) + ';font-family:Roboto,Arial,sans-serif;text-align:left');
                root.id = opts.id;
                // Top left: YouTube's own toasts (TizenTube uses them too) take
                // the top right third of the screen, and YT Mod's start toast the
                // bottom right. Kept to the left half so the two never touch.
                notices = el('div', 'position:fixed;left:3.6vh;top:' + (opts.noticeTop || 4.4) + 'vh;display:flex;flex-direction:column;align-items:flex-start;pointer-events:none');
                root.appendChild(notices);
            }
            if (root.parentNode !== parent) parent.appendChild(root);
            return true;
        }

        function notice(text, background) {
            return el('div', 'margin-bottom:1.2vh;max-width:48vw;padding:1.5vh 2.6vh;border-radius:1.1vh;font-size:2.4vh;line-height:1.3;color:#fff;' +
                'background:' + background + ';box-shadow:0 .6vh 2.2vh rgba(0,0,0,.5)', text);
        }

        function toast(text, ms) {
            if (!mount()) return;
            if (toastEl && toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
            if (toastTimer) clearTimeout(toastTimer);
            toastEl = notice(text, '#1f4f7a');
            toastEl.className = 'ytmod-st-toast';
            notices.appendChild(toastEl);
            var mine = toastEl;
            toastTimer = setTimeout(function () {
                if (mine.parentNode) mine.parentNode.removeChild(mine);
            }, ms || 6000);
        }

        function svg(tag, attrs) {
            var e = doc.createElementNS(SVG, tag);
            for (var k in attrs) e.setAttribute(k, attrs[k]);
            return e;
        }

        // False where there is no element.animate(): then nothing moves.
        function move(node, frames, ms, more) {
            if (typeof node.animate !== 'function') return false;
            var timing = more || {};
            timing.duration = ms;
            try { node.animate(frames, timing); } catch (e) { return false; }
            return true;
        }

        // The buddy, or an empty box where it cannot be drawn: the card and,
        // above all, the lock screen must come up without it.
        function buddy(size) {
            try {
                var b = drawBuddy(size);
                b.set('calm', 'happy', 1);
                return b;
            } catch (e) {
                return { node: el('div', ''), set: function () { } };
            }
        }

        // The buddy, `size` vh wide. set(tone, mood, frac): frac is the share
        // of the time left, 1 (all the time left) to 0.
        function drawBuddy(size) {
            var node = svg('svg', { viewBox: '-8 -12 116 120' });
            node.style.cssText = 'display:block;overflow:visible;width:' + size + 'vh;height:' + (size * 120 / 116).toFixed(2) + 'vh';
            var f = (opts.figure || alarmClock)(svg);
            for (var i = 0; i < f.parts.length; i++) node.appendChild(f.parts[i]);
            var now = {};

            function set(tone, mood, frac) {
                if (tone !== now.tone) {
                    var c = TONES[tone] || TONES.calm;
                    f.tone(c[0], c[1]);
                    now.tone = tone;
                }
                if (mood !== now.mood) {
                    while (f.face.firstChild) f.face.removeChild(f.face.firstChild);
                    var shapes = MOODS[mood] || MOODS.happy;
                    for (var k = 0; k < shapes.length; k++) f.face.appendChild(svg(shapes[k][0], shapes[k][1]));
                    now.mood = mood;
                }
                frac = Math.max(0, Math.min(1, frac));
                if (frac !== now.frac) {
                    f.left(frac);
                    now.frac = frac;
                }
            }

            return { node: node, set: set };
        }

        // Kept small, about a twelfth of the screen high: it stays up for minutes
        // over the video. The type is as small as can be read from a sofa.
        function makeCard() {
            var node = el('div', 'display:flex;align-items:center;margin-bottom:1.2vh;padding:.7vh 3vh .7vh 1.3vh;border-radius:5vh;' +
                'background:#fffaf0;border:.35vh solid #fff;box-shadow:0 .4vh 0 rgba(0,0,0,.25),0 .8vh 1.8vh rgba(0,0,0,.4)');
            node.className = 'ytmod-st-timer';
            // Two boxes, as an element runs one movement at a time: the outer
            // one bobs all along, the inner one wobbles and bounces.
            var bob = el('div', 'flex:none');
            var jolt = el('div', '');
            var b = buddy(6.3);
            jolt.appendChild(b.node);
            bob.appendChild(jolt);
            var text = el('div', 'margin-left:1.3vh');
            var caption = el('div', 'max-width:40vh;font-size:1.9vh;font-weight:bold;line-height:1.1;color:#6c7090');
            caption.className = 'ytmod-st-caption';
            // One height whatever the type size, so the card keeps its shape.
            var big = el('div', 'height:4vh;line-height:4.2vh;font-size:3.4vh;font-weight:bold;white-space:nowrap;color:' + INK);
            big.className = 'ytmod-st-big';
            // Scaled from its left edge, or a bouncing number would push into the buddy.
            big.style.webkitTransformOrigin = big.style.transformOrigin = 'left center';
            text.appendChild(caption);
            text.appendChild(big);
            node.appendChild(bob);
            node.appendChild(text);
            move(bob, [{ transform: 'translateY(.2vh)' }, { transform: 'translateY(-.2vh)' }],
                900, { iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' });
            return { node: node, buddy: b, jolt: jolt, caption: caption, big: big, tone: null };
        }

        // The countdown counter, top left, for a child to read:
        //   d: { tone, mood, frac, caption, big, pop } | null to take it away
        // tone and mood pick the buddy's colour and face (TONES, MOODS), frac
        // is how much of its rim is left; `big` is the time in large type under
        // the `caption` line (which may be ''); pop makes every new `big`
        // bounce, for the last seconds.
        function timer(d) {
            if (!d) {
                if (!counter) return;
                var old = counter.node;
                counter = null;
                old.className = '';
                var drop = function () { if (old.parentNode) old.parentNode.removeChild(old); };
                if (move(old, [{ opacity: 1, transform: 'translateX(0)' }, { opacity: 0, transform: 'translateX(-30vh)' }], 260, { fill: 'forwards', easing: 'ease-in' })) setTimeout(drop, 260);
                else drop();
                return;
            }
            if (!mount()) return;
            var fresh = !counter;
            if (fresh) {
                counter = makeCard();
                notices.insertBefore(counter.node, notices.firstChild);
                move(counter.node, [{ opacity: 0, transform: 'translateX(-30vh)' }, { opacity: 1, transform: 'translateX(0)' }], 450, { easing: 'cubic-bezier(.2,1.4,.4,1)' });
            }
            var c = counter;
            c.buddy.set(d.tone, d.mood, d.frac);
            if (d.tone !== c.tone) {
                var color = (TONES[d.tone] || TONES.calm)[0];
                c.node.style.borderColor = color;
                c.big.style.color = d.tone === 'last' ? color : INK;
                c.tone = d.tone;
                // A new stage: the buddy shakes itself.
                move(c.jolt, [{ transform: 'rotate(-14deg)' }, { transform: 'rotate(11deg)' }, { transform: 'rotate(-6deg)' }, { transform: 'rotate(0deg)' }], 700, { easing: 'ease-out' });
            }
            var caption = d.caption || '';
            if (c.caption.textContent !== caption) {
                c.caption.textContent = caption;
                c.caption.style.display = caption ? '' : 'none';
            }
            if (c.big.textContent !== d.big) {
                c.big.textContent = d.big;
                c.big.style.fontSize = d.pop ? '3.8vh' : '3.4vh';
                if (d.pop && !fresh) {
                    move(c.big, [{ transform: 'scale(1.55)' }, { transform: 'scale(1)' }], 380, { easing: 'cubic-bezier(.3,1.6,.5,1)' });
                    move(c.jolt, [{ transform: 'scale(1.16)' }, { transform: 'scale(1)' }], 380, { easing: 'ease-out' });
                }
            }
        }

        // A bar of p.count parts: p.done of them filled, the next one outlined.
        // Returns what makes the part that was just filled bounce, to be called
        // once the bar is on the page.
        function drawProgress(card, p) {
            var line = el('div', 'display:flex;margin-top:3.4vh');
            line.className = 'ytmod-st-progress';
            for (var i = 0; i < p.count; i++) {
                var state = i < p.done ? 'done' : i === p.done ? 'now' : '';
                var part = el('div', 'flex:1;box-sizing:border-box;height:2.2vh;border-radius:1.1vh;' +
                    'border:.3vh solid ' + (state === 'now' ? '#d3e8ff' : 'transparent') + ';' +
                    'background:' + (state === 'done' ? '#17b890' : 'rgba(255,255,255,.14)') + (i ? ';margin-left:1vh' : ''));
                part.className = 'ytmod-st-step' + (state ? ' ytmod-st-' + state : '');
                line.appendChild(part);
            }
            card.appendChild(line);
            // Not for what was filled before the first bar was drawn.
            if (stepsDone !== null && p.done > stepsDone) filledAt = Date.now();
            stepsDone = p.done;
            return function () {
                // Goes on where it was when the screen is drawn again meanwhile.
                var gone = Date.now() - filledAt;
                if (!p.done || gone < 0 || gone >= FILL_MS) return;
                move(line.childNodes[p.done - 1], [{ transform: 'scale(1.1,1.9)' }, { transform: 'scale(1)' }], FILL_MS, { delay: -gone, easing: 'cubic-bezier(.3,1.6,.5,1)' });
            };
        }

        // Answers to choose from, side by side. mark: 'right' | 'wrong' | ''.
        function drawTiles(card, d) {
            var line = el('div', 'display:flex;margin-top:3.4vh');
            for (var i = 0; i < d.tiles.length; i++) {
                var mark = d.tiles[i].mark;
                var focused = i === d.tileFocus;
                var background = mark === 'right' ? '#12805f' : mark === 'wrong' ? '#b8352e' : focused ? '#2b7bb9' : 'rgba(255,255,255,.1)';
                var tile = el('div', 'flex:1;box-sizing:border-box;padding:2.2vh 0;text-align:center;font-size:6vh;font-weight:bold;line-height:1.2;color:#fff;' +
                    'border-radius:2vh;border:.5vh solid ' + (focused ? '#8cc4f0' : 'transparent') + ';background:' + background +
                    (i ? ';margin-left:2vh' : ''), d.tiles[i].label);
                tile.className = 'ytmod-st-tile' + (focused ? ' ytmod-st-focus' : '') + (mark ? ' ytmod-st-' + mark : '');
                line.appendChild(tile);
            }
            card.appendChild(line);
        }

        function drawMenu(card, d) {
            var list = el('div', 'margin-top:3vh');
            for (var i = 0; i < d.items.length; i++) {
                var it = d.items[i];
                var focused = i === d.focus;
                var row = el('div', 'display:flex;justify-content:space-between;align-items:center;font-size:3.2vh;padding:1.5vh 2.6vh;margin-bottom:.6vh;' +
                    'border-radius:1.1vh;border:.3vh solid ' + (focused ? '#8cc4f0' : 'transparent') + ';' +
                    (focused ? 'background:#2b7bb9;color:#fff;font-weight:bold' : 'background:rgba(255,255,255,.06)'));
                row.className = 'ytmod-st-item' + (focused ? ' ytmod-st-focus' : '');
                row.appendChild(el('span', '', it.label));
                row.appendChild(el('span', 'font-weight:normal;font-size:2.6vh;margin-left:3vh;color:' + (focused ? '#dbeeff' : '#9a9a9a'), it.value || ''));
                list.appendChild(row);
            }
            card.appendChild(list);
        }

        function drawPin(card, d) {
            var dots = el('div', 'display:flex;justify-content:center;margin-top:3vh');
            for (var i = 0; i < 4; i++) {
                dots.appendChild(el('div', 'width:2.8vh;height:2.8vh;margin:0 1.2vh;border-radius:50%;border:.3vh solid #8cc4f0;' +
                    (i < d.count ? 'background:#8cc4f0' : '')));
            }
            card.appendChild(dots);
            var message = el('div', 'height:3.6vh;margin-top:1.6vh;font-size:2.6vh;color:#ffb4ae;text-align:center', d.message || '');
            message.className = 'ytmod-st-message';
            card.appendChild(message);
            var grid = el('div', 'width:31.2vh;margin:1vh auto 0;display:flex;flex-wrap:wrap');
            for (var k = 0; k < PIN_KEYS.length; k++) {
                var focused = k === d.focus;
                var key = el('div', 'width:8.8vh;height:8.8vh;margin:.8vh;box-sizing:border-box;border-radius:1.4vh;font-size:4vh;line-height:8.2vh;text-align:center;' +
                    'border:.3vh solid ' + (focused ? '#8cc4f0' : 'transparent') + ';' +
                    (focused ? 'background:#2b7bb9;color:#fff;font-weight:bold' : 'background:rgba(255,255,255,.08)'), PIN_KEYS[k]);
                key.className = 'ytmod-st-key' + (focused ? ' ytmod-st-focus' : '');
                grid.appendChild(key);
            }
            card.appendChild(grid);
        }

        // d: { type: 'menu', title, sub, items: [{ label, value }], focus, hint,
        //       hero: { tone, mood, frac, big } to head it with the buddy,
        //       progress: { done, count }, a bar above the tiles,
        //       tiles: [{ label, mark }], tileFocus: a line of answers above the items }
        //  | { type: 'pin', title, message, count, focus, hint }
        //  | null to remove the overlay
        function show(d) {
            var json = d ? JSON.stringify(d) : null;
            if (json === shown) return;
            if (!d) {
                if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
                overlay = null;
                shown = null;
                return;
            }
            if (!mount()) return;
            // The screens a limit puts up are a child's to look at: night sky
            // and the buddy. The parent's own screens stay plain.
            var next = el('div', 'position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;align-items:center;justify-content:center;color:#f1f1f1;' +
                'background:' + (d.hero ? 'radial-gradient(circle at 28% 24%,rgba(44,54,130,.97),rgba(13,14,44,.98) 75%)' : 'rgba(12,12,12,.97)'));
            next.className = 'ytmod-st-overlay ytmod-st-' + d.type;
            var card = el('div', 'width:' + (d.type === 'pin' ? '56vh' : '100vh') + ';max-width:90vw');
            var head = card;
            if (d.hero) {
                var row = el('div', 'display:flex;align-items:center');
                var b = buddy(d.hero.big ? 22 : 17);
                b.set(d.hero.tone, d.hero.mood, d.hero.frac);
                var seat = el('div', 'flex:none;margin-right:4.4vh');
                seat.className = 'ytmod-st-hero';
                seat.appendChild(b.node);
                row.appendChild(seat);
                head = el('div', '');
                row.appendChild(head);
                card.appendChild(row);
            }
            var title = el('div', 'font-size:5.4vh;font-weight:bold;' + (d.type === 'pin' ? 'text-align:center' : ''), d.title);
            title.className = 'ytmod-st-title';
            head.appendChild(title);
            if (d.hero && d.hero.big) {
                var big = el('div', 'font-size:10vh;font-weight:bold;line-height:1.2;color:' + (TONES[d.hero.tone] || TONES.calm)[1], d.hero.big);
                big.className = 'ytmod-st-big';
                head.appendChild(big);
            }
            if (d.sub) {
                var sub = el('div', 'font-size:2.9vh;line-height:1.4;color:' + (d.hero ? '#b9bde0' : '#aaa') + ';margin-top:1.4vh', d.sub);
                sub.className = 'ytmod-st-sub';
                head.appendChild(sub);
            }
            var bounce = d.progress ? drawProgress(card, d.progress) : null;
            if (d.tiles) drawTiles(card, d);
            if (d.type === 'pin') drawPin(card, d); else drawMenu(card, d);
            if (d.hint) card.appendChild(el('div', 'font-size:2.4vh;color:#8a8a8a;margin-top:3vh;' + (d.type === 'pin' ? 'text-align:center' : ''), d.hint));
            next.appendChild(card);
            if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
            overlay = next;
            root.appendChild(overlay);
            if (bounce) bounce();
            shown = json;
        }

        return { toast: toast, timer: timer, show: show };
    }

    ST.ui = { create: create, intent: intent, PIN_KEYS: PIN_KEYS };
})(typeof __ST !== 'undefined' ? __ST : module.exports);

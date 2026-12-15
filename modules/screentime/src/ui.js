/* Screen Time drawing: notices in the corner and one full-screen overlay
 * (a menu or the PIN pad). No innerHTML and no <style> element, so it works
 * under YouTube's Trusted Types / CSP; sizes are in vh so 720p TVs scale.
 */
(function (ST) {
    'use strict';

    var PIN_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✕'];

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

    function create(doc) {
        var root = null;
        var notices = null;
        var chipEl = null;
        var toastEl = null;
        var toastTimer = null;
        var overlay = null;
        var shown = null;       // JSON of what the overlay shows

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
                root = el('div', 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;font-family:Roboto,Arial,sans-serif;text-align:left');
                root.id = 'ytmod-screentime';
                // Top left: YouTube's own toasts (TizenTube uses them too) take
                // the top right third of the screen, and YT Mod's start toast the
                // bottom right. Kept to the left half so the two never touch.
                notices = el('div', 'position:fixed;left:3.6vh;top:4.4vh;display:flex;flex-direction:column;align-items:flex-start;pointer-events:none');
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

        // A notice that stays until chip(null).
        function chip(text) {
            if (!text) {
                if (chipEl && chipEl.parentNode) chipEl.parentNode.removeChild(chipEl);
                chipEl = null;
                return;
            }
            if (!mount()) return;
            if (!chipEl) {
                chipEl = notice('', '#9a6b00');
                chipEl.className = 'ytmod-st-chip';
                notices.insertBefore(chipEl, notices.firstChild);
            }
            if (chipEl.textContent !== text) chipEl.textContent = text;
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

        // d: { type: 'menu', title, sub, items: [{ label, value }], focus, hint }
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
            var next = el('div', 'position:fixed;left:0;top:0;width:100vw;height:100vh;display:flex;align-items:center;justify-content:center;' +
                'background:rgba(12,12,12,.97);color:#f1f1f1');
            next.className = 'ytmod-st-overlay ytmod-st-' + d.type;
            var card = el('div', 'width:' + (d.type === 'pin' ? '56vh' : '100vh') + ';max-width:90vw');
            var title = el('div', 'font-size:5.4vh;font-weight:bold;' + (d.type === 'pin' ? 'text-align:center' : ''), d.title);
            title.className = 'ytmod-st-title';
            card.appendChild(title);
            if (d.sub) {
                var sub = el('div', 'font-size:2.9vh;line-height:1.4;color:#aaa;margin-top:1.4vh', d.sub);
                sub.className = 'ytmod-st-sub';
                card.appendChild(sub);
            }
            if (d.type === 'pin') drawPin(card, d); else drawMenu(card, d);
            if (d.hint) card.appendChild(el('div', 'font-size:2.4vh;color:#8a8a8a;margin-top:3vh;' + (d.type === 'pin' ? 'text-align:center' : ''), d.hint));
            next.appendChild(card);
            if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
            overlay = next;
            root.appendChild(overlay);
            shown = json;
        }

        return { toast: toast, chip: chip, show: show };
    }

    ST.ui = { create: create, intent: intent, PIN_KEYS: PIN_KEYS };
})(typeof __ST !== 'undefined' ? __ST : module.exports);

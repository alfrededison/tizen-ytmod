/* On-screen PIN pad for the launcher: Samsung's newer remotes have no number
 * keys, so the digits are picked with the arrows; number keys (remote,
 * SmartThings, keyboard) work too. Draws into #pinDots / #pinMessage / #pinGrid. Plain ES5.
 */
(function () {
    'use strict';

    var KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✕'];
    var LENGTH = 4;
    var value = '';
    var focus = 0;
    var handlers = {};

    function $(id) { return document.getElementById(id); }

    function render() {
        var dots = '';
        for (var i = 0; i < LENGTH; i++) dots += '<span class="dot' + (i < value.length ? ' filled' : '') + '"></span>';
        $('pinDots').innerHTML = dots;
        var grid = '';
        for (var k = 0; k < KEYS.length; k++) grid += '<span class="pinkey' + (k === focus ? ' focus' : '') + '">' + KEYS[k] + '</span>';
        $('pinGrid').innerHTML = grid;
    }

    function press(ch) {
        if (ch === '✕') { if (handlers.onCancel) handlers.onCancel(); return; }
        if (ch === '⌫') { value = value.slice(0, -1); return render(); }
        value += ch;
        if (value.length < LENGTH) return render();
        var pin = value;
        value = '';
        render();
        if (handlers.onDone) handlers.onDone(pin);
    }

    window.PinPad = {
        // opts: { onDone(pin), onCancel() }
        open: function (opts) {
            handlers = opts || {};
            value = '';
            focus = 0;
            $('pinMessage').textContent = '';
            render();
        },
        error: function (text) {
            $('pinMessage').textContent = text;
        },
        key: function (k) {
            if (k === 38) { if (focus >= 3) focus -= 3; }
            else if (k === 40) { if (focus < 9) focus += 3; }
            else if (k === 37) { if (focus % 3 > 0) focus -= 1; }
            else if (k === 39) { if (focus % 3 < 2) focus += 1; }
            else if (k === 13) return press(KEYS[focus]);
            else if (k === 8) return press('⌫');
            else if (k === 10009 || k === 27) return press('✕');
            else if (k >= 48 && k <= 57) return press(String(k - 48));
            else if (k >= 96 && k <= 105) return press(String(k - 96));
            else return;
            render();
        }
    };
})();

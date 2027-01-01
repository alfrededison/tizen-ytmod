/* Math Tube's figure, in place of Screen Time's alarm clock: a pocket
 * calculator with a face on its display, the four signs on its keys, and a
 * bar above them for the time left. See `figure` in shared/ui.js.
 */
(function (MT) {
    'use strict';

    var BAR = 64;       // the length of the bar

    MT.calculator = function (svg) {
        var body = svg('rect', { x: 7, y: -10, width: 86, height: 116, rx: 15 });
        // The faces are drawn for the middle of the clock; moved up into the display.
        var face = svg('g', { transform: 'translate(0 -26)' });
        var track = svg('rect', { x: 18, y: 54, width: BAR, height: 5, rx: 2.5 });
        var bar = svg('rect', { x: 18, y: 54, width: BAR, height: 5, rx: 2.5, fill: '#fff' });
        var parts = [
            body,
            svg('rect', { x: 15, y: -2, width: 70, height: 50, rx: 9, fill: '#ffd94d' }),
            svg('circle', { cx: 26, cy: 33, r: 5, fill: '#ff8fa3', opacity: .7 }),
            svg('circle', { cx: 74, cy: 33, r: 5, fill: '#ff8fa3', opacity: .7 }),
            face, track, bar
        ];
        // The keys: + − above × ÷.
        var signs = [
            [18, 64, 'M34 68 V76 M30 72 H38'],
            [52, 64, 'M62 72 H72'],
            [18, 84, 'M30.5 88.5 L37.5 95.5 M37.5 88.5 L30.5 95.5'],
            [52, 84, 'M62 92 H72 M67 87.4 V87.5 M67 96.5 V96.6']
        ];
        var ink = [];
        for (var i = 0; i < signs.length; i++) {
            parts.push(svg('rect', { x: signs[i][0], y: signs[i][1], width: 30, height: 16, rx: 5, fill: '#fff' }));
            var sign = svg('path', { d: signs[i][2], fill: 'none', 'stroke-width': 3.2, 'stroke-linecap': 'round' });
            ink.push(sign);
            parts.push(sign);
        }
        return {
            parts: parts,
            face: face,
            // color: the tone itself; pale: its used-up part.
            tone: function (color, pale) {
                body.setAttribute('fill', color);
                track.setAttribute('fill', pale);
                track.setAttribute('opacity', .45);
                for (var k = 0; k < ink.length; k++) ink[k].setAttribute('stroke', color);
            },
            left: function (frac) { bar.setAttribute('width', (BAR * frac).toFixed(2)); }
        };
    };
})(typeof __ST !== 'undefined' ? __ST : module.exports);

/* Strings every built-in module uses, and the lookup: English and Vietnamese,
 * picked from the page's language (YouTube sets <html lang>), then the
 * browser's. */
(function (ST) {
    'use strict';

    var COMMON = {
        en: {
            parentPin: 'parent PIN',
            settings: 'Settings…',
            settingsOf: 'Settings',
            pinNone: 'not set',
            pinSaved: 'YT Mod: PIN saved',
            exit: 'Exit YouTube',
            pinTitle: 'Parent PIN',
            pinNew: 'Choose a 4-digit parent PIN',
            pinRepeat: 'Enter the PIN again',
            pinMismatch: 'The two PINs differ. Try again.',
            pinWrong: 'Wrong PIN · {n} tries left',
            pinLocked: 'Too many wrong PINs. Try again in {n} s.',
            pinHint: '▲▼◀▶ move · OK press · BACK cancel',
            off: 'Off',
            min: '{n} min',
            changePin: 'change',
            settingsHint: '▲▼ choose · ◀▶ or OK change · BACK close',
            menuHint: '▲▼ choose · OK select'
        },
        vi: {
            parentPin: 'PIN phụ huynh',
            settings: 'Cài đặt…',
            settingsOf: 'Cài đặt',
            pinNone: 'chưa đặt',
            pinSaved: 'YT Mod: đã lưu PIN',
            exit: 'Thoát YouTube',
            pinTitle: 'PIN phụ huynh',
            pinNew: 'Đặt PIN phụ huynh gồm 4 số',
            pinRepeat: 'Nhập lại PIN',
            pinMismatch: 'Hai lần nhập không khớp. Thử lại.',
            pinWrong: 'Sai PIN · còn {n} lần',
            pinLocked: 'Sai quá nhiều lần. Thử lại sau {n} giây.',
            pinHint: '▲▼◀▶ di chuyển · OK bấm · BACK hủy',
            off: 'Tắt',
            min: '{n} phút',
            changePin: 'đổi',
            settingsHint: '▲▼ chọn · ◀▶ hoặc OK đổi · BACK đóng',
            menuHint: '▲▼ chọn · OK xác nhận'
        }
    };

    function pickLang(candidates) {
        for (var i = 0; i < candidates.length; i++) {
            var c = String(candidates[i] || '').toLowerCase();
            if (!c) continue;
            return c.indexOf('vi') === 0 ? 'vi' : 'en';
        }
        return 'en';
    }

    // strings: the module's own, { en, vi }, which win over the common ones.
    // getLang is called on every lookup: <html lang> is not there yet when the
    // module starts.
    function create(getLang, strings) {
        return function t(key, vars) {
            var lang = getLang();
            var tables = [strings[lang], COMMON[lang], strings.en, COMMON.en];
            var text = key;
            for (var i = 0; i < tables.length; i++) {
                if (tables[i] && tables[i][key] !== undefined) { text = tables[i][key]; break; }
            }
            if (vars) {
                text = text.replace(/\{(\w+)\}/g, function (m, name) { return vars[name] !== undefined ? vars[name] : m; });
            }
            return text;
        };
    }

    ST.i18n = { create: create, pickLang: pickLang };
})(typeof __ST !== 'undefined' ? __ST : module.exports);

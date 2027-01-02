/* Launcher strings for the splash hint and the Modules screens, in English
 * and Vietnamese. The diagnostic screens (launch steps, log) stay English:
 * their text comes from the service. Plain ES5.
 */
(function () {
    'use strict';

    var STRINGS = {
        en: {
            splashHint: '<b>▲</b>/<b class="green">GREEN</b> TizenTube · <b>▼</b>/<b class="red">RED</b> modules · <b>OK</b> start now · <b>BACK</b> exit',
            statusHint: '<b>OK</b> retry · <b class="green">GREEN</b> TizenTube · <b class="red">RED</b> modules · <b>BACK</b> exit',
            listHint: '<b>▲▼</b> choose · <b>OK</b> select · <b>BACK</b> return',
            noModules: 'no modules',
            nModules: '{n} custom',
            modulesHeading: 'Modules',
            modulesIntro: 'Extra scripts loaded into YouTube next to TizenTube. Screen Time limits how long YouTube can be watched, Math Tube asks a sum every few minutes; set them up inside YouTube with the YELLOW button.',
            addModule: '+ Add a module…',
            windowMode: 'Open YouTube without restarting the app (trial)',
            windowModeOn: 'On. YouTube opens in one go. The first time, you may have to sign in and set up TizenTube again; if it does not work on this TV, the app restarts as before.',
            windowModeOff: 'Off. The app restarts once to open YouTube.',
            on: 'on',
            off: 'off',
            stIntro: 'Turn Screen Time off, use the copy that came with YT Mod, or pick a release from GitHub.',
            mtIntro: 'Turn Math Tube off, use the copy that came with YT Mod, or pick a release from GitHub.',
            stOff: 'Off',
            stBundled: 'Bundled',
            stLatest: 'Latest from GitHub',
            offline: 'offline',
            now: 'now {v}',
            sameAsBundled: 'same as bundled',
            loadingGithub: 'Loading versions from GitHub…',
            noGithub: 'Could not reach GitHub ({e}). The bundled copy still works.',
            saved: 'Saved.',
            turnOn: 'Turn on',
            turnOff: 'Turn off',
            remove: 'Remove',
            removed: 'Removed {name}.',
            addHeading: 'Add a module',
            addIntro: 'Type the full https address of a .js file. It is loaded into YouTube on every start. Only add scripts you trust: a module can do anything in YouTube, also with your Google account.',
            addHint: '<b>OK</b> keyboard · <b>Done</b> add · <b>BACK</b> cancel',
            adding: 'Downloading…',
            added: 'Added {name}.',
            pinHeading: 'Parent PIN',
            pinIntro: 'The modules are protected. Enter the parent PIN to change them.',
            pinNew: 'Choose a 4-digit PIN. It protects this screen and the modules\' settings in YouTube.',
            pinRepeat: 'Enter the PIN again',
            pinMismatch: 'The two PINs differ. Try again.',
            pinWrong: 'Wrong PIN · {n} tries left',
            pinLocked: 'Too many wrong PINs. Try again in {n} s.',
            pinSaved: 'PIN saved.',
            pinNone: 'not set',
            pinChange: 'change',
            pinIntroWindow: 'There is a parent PIN. Enter it once so that YouTube can open without restarting the app. BACK opens it the old way.',
            pinHint: '<b>▲▼◀▶</b> move · <b>OK</b> press · <b>BACK</b> cancel'
        },
        vi: {
            splashHint: '<b>▲</b>/<b class="green">XANH LÁ</b> TizenTube · <b>▼</b>/<b class="red">ĐỎ</b> module · <b>OK</b> mở ngay · <b>BACK</b> thoát',
            statusHint: '<b>OK</b> thử lại · <b class="green">XANH LÁ</b> TizenTube · <b class="red">ĐỎ</b> module · <b>BACK</b> thoát',
            listHint: '<b>▲▼</b> chọn · <b>OK</b> xác nhận · <b>BACK</b> quay lại',
            noModules: 'không có module',
            nModules: '{n} module tự thêm',
            modulesHeading: 'Module',
            modulesIntro: 'Các script nạp thêm vào YouTube cùng TizenTube. Screen Time giới hạn giờ xem YouTube, Math Tube cứ vài phút hỏi một phép toán; cài đặt ngay trong YouTube bằng nút VÀNG.',
            addModule: '+ Thêm module…',
            windowMode: 'Mở YouTube không khởi động lại app (thử nghiệm)',
            windowModeOn: 'Đã bật. YouTube mở một lần là xong. Lần đầu có thể phải đăng nhập và chỉnh lại TizenTube; nếu TV không chạy được, app tự khởi động lại như cũ.',
            windowModeOff: 'Đã tắt. App khởi động lại một lần để mở YouTube.',
            on: 'bật',
            off: 'tắt',
            stIntro: 'Tắt Screen Time, dùng bản đi kèm YT Mod, hoặc chọn một bản phát hành trên GitHub.',
            mtIntro: 'Tắt Math Tube, dùng bản đi kèm YT Mod, hoặc chọn một bản phát hành trên GitHub.',
            stOff: 'Tắt',
            stBundled: 'Đi kèm',
            stLatest: 'Mới nhất từ GitHub',
            offline: 'không cần mạng',
            now: 'hiện là {v}',
            sameAsBundled: 'giống bản đi kèm',
            loadingGithub: 'Đang lấy danh sách phiên bản từ GitHub…',
            noGithub: 'Không kết nối được GitHub ({e}). Bản đi kèm vẫn dùng được.',
            saved: 'Đã lưu.',
            turnOn: 'Bật',
            turnOff: 'Tắt',
            remove: 'Xóa',
            removed: 'Đã xóa {name}.',
            addHeading: 'Thêm module',
            addIntro: 'Nhập địa chỉ https đầy đủ của một file .js. File được nạp vào YouTube mỗi lần mở. Chỉ thêm script bạn tin tưởng: module làm được mọi thứ trong YouTube, kể cả với tài khoản Google của bạn.',
            addHint: '<b>OK</b> bàn phím · <b>Done</b> thêm · <b>BACK</b> hủy',
            adding: 'Đang tải…',
            added: 'Đã thêm {name}.',
            pinHeading: 'PIN phụ huynh',
            pinIntro: 'Danh sách module đang được bảo vệ. Nhập PIN phụ huynh để thay đổi.',
            pinNew: 'Đặt PIN gồm 4 số. PIN này bảo vệ màn hình này và cài đặt của các module trong YouTube.',
            pinRepeat: 'Nhập lại PIN',
            pinMismatch: 'Hai lần nhập không khớp. Thử lại.',
            pinWrong: 'Sai PIN · còn {n} lần',
            pinLocked: 'Sai quá nhiều lần. Thử lại sau {n} giây.',
            pinSaved: 'Đã lưu PIN.',
            pinNone: 'chưa đặt',
            pinChange: 'đổi',
            pinIntroWindow: 'Đang có PIN phụ huynh. Nhập một lần để YouTube mở được mà không khởi động lại app. BACK để mở theo cách cũ.',
            pinHint: '<b>▲▼◀▶</b> di chuyển · <b>OK</b> bấm · <b>BACK</b> hủy'
        }
    };

    function langOf(code) {
        return /^vi/i.test(String(code || '')) ? 'vi' : 'en';
    }

    var lang = langOf(window.navigator && window.navigator.language);

    function T(key, vars) {
        var text = STRINGS[lang][key];
        if (text === undefined) text = STRINGS.en[key] !== undefined ? STRINGS.en[key] : key;
        if (vars) text = text.replace(/\{(\w+)\}/g, function (m, name) { return vars[name] !== undefined ? vars[name] : m; });
        return text;
    }

    T.setLang = function (code) {
        var next = langOf(code);
        var changed = next !== lang;
        lang = next;
        return changed;
    };
    T.lang = function () { return lang; };

    window.T = T;
})();

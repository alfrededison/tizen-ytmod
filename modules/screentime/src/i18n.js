/* Screen Time strings: English and Vietnamese, picked from the page's
 * language (YouTube sets <html lang>), then the browser's. */
(function (ST) {
    'use strict';

    var STRINGS = {
        en: {
            hintSetup: 'Screen Time is on. Press the YELLOW button to set viewing limits.',
            capSoon: 'Almost time to stop!',
            bigSoon: '{n} minutes left',
            capLast: 'Time is nearly up!',
            capBreak: 'Eye break coming up!',
            capGrace: 'Time\'s up! Let\'s finish this video',
            lockedTitle: 'Time\'s up!',
            lockedSession: 'This viewing session is over.',
            lockedDaily: 'Today\'s viewing time is used up ({used} of {limit} min).',
            addMinutes: '+{n} minutes',
            parentPin: 'parent PIN',
            settings: 'Settings…',
            exit: 'Exit YouTube',
            breakTitle: 'Eye break',
            breakSub: 'Look at something far away. The video comes back on its own.',
            skipBreak: 'Skip the break',
            minLeft: '{n} min left',
            newSession: 'New session…',
            chooseTitle: 'Session length',
            chooseSub: 'A session runs on its own: the daily limit and eye breaks wait until it ends, and it uses none of today\'s time.',
            endSession: 'End the session',
            sessionStarted: 'Screen Time: session started · {length}',
            sessionEnded: 'Screen Time: session ended',
            sessionOver: 'over',
            pastTitle: 'Go past the daily limit?',
            pastSub: '{n} min left today. This session would be longer than that.',
            pastNo: 'Go back',
            pastYes: 'Yes, allow it',
            noLimit: 'no limit',
            minutes: '{n} minutes',
            unlimited: 'No limit this time',
            pinTitle: 'Parent PIN',
            pinNew: 'Choose a 4-digit parent PIN',
            pinRepeat: 'Enter the PIN again',
            pinMismatch: 'The two PINs differ. Try again.',
            pinWrong: 'Wrong PIN · {n} tries left',
            pinLocked: 'Too many wrong PINs. Try again in {n} s.',
            pinSaved: 'Screen Time: PIN saved',
            pinHint: '▲▼◀▶ move · OK press · BACK cancel',
            settingsTitle: 'Screen Time settings',
            optDaily: 'Daily limit',
            optSession: 'Viewing session…',
            optGrace: 'Let the current video finish',
            optBreakEvery: 'Eye break after',
            optBreakLen: 'Break length',
            off: 'Off',
            min: '{n} min',
            upTo: 'up to {n} min',
            addToday: 'Add 15 minutes to today',
            added: 'Screen Time: 15 minutes added to today',
            changePin: 'Change PIN',
            today: 'Today: {used} min watched',
            todayOf: 'Today: {used} of {limit} min watched',
            settingsHint: '▲▼ choose · ◀▶ or OK change · BACK close',
            menuHint: '▲▼ choose · OK select',
            entrySummary: 'Viewing limits for children'
        },
        vi: {
            hintSetup: 'Screen Time đang bật. Nhấn nút VÀNG để đặt giới hạn xem.',
            capSoon: 'Sắp hết giờ xem rồi nhé!',
            bigSoon: 'Còn {n} phút',
            capLast: 'Sắp hết giờ rồi!',
            capBreak: 'Sắp đến giờ nghỉ mắt!',
            capGrace: 'Hết giờ rồi! Xem nốt video này nhé',
            lockedTitle: 'Hết giờ rồi!',
            lockedSession: 'Phiên xem này đã hết.',
            lockedDaily: 'Hôm nay đã xem đủ giờ ({used}/{limit} phút).',
            addMinutes: '+{n} phút',
            parentPin: 'PIN phụ huynh',
            settings: 'Cài đặt…',
            exit: 'Thoát YouTube',
            breakTitle: 'Nghỉ mắt nào!',
            breakSub: 'Nhìn ra xa một lúc nhé. Hết giờ nghỉ, video sẽ tự chạy tiếp.',
            skipBreak: 'Bỏ qua giờ nghỉ',
            minLeft: 'còn {n} phút',
            newSession: 'Phiên mới…',
            chooseTitle: 'Thời lượng phiên',
            chooseSub: 'Phiên xem tính giờ riêng: tạm ngưng giới hạn ngày và nghỉ mắt, không trừ vào giờ xem hôm nay.',
            endSession: 'Kết thúc phiên',
            sessionStarted: 'Screen Time: đã bắt đầu phiên · {length}',
            sessionEnded: 'Screen Time: đã kết thúc phiên',
            sessionOver: 'đã hết',
            pastTitle: 'Cho xem quá giới hạn ngày?',
            pastSub: 'Hôm nay còn {n} phút. Phiên này sẽ dài hơn mức đó.',
            pastNo: 'Quay lại',
            pastYes: 'Đồng ý cho xem',
            noLimit: 'không giới hạn',
            minutes: '{n} phút',
            unlimited: 'Không giới hạn lần này',
            pinTitle: 'PIN phụ huynh',
            pinNew: 'Đặt PIN phụ huynh gồm 4 số',
            pinRepeat: 'Nhập lại PIN',
            pinMismatch: 'Hai lần nhập không khớp. Thử lại.',
            pinWrong: 'Sai PIN · còn {n} lần',
            pinLocked: 'Sai quá nhiều lần. Thử lại sau {n} giây.',
            pinSaved: 'Screen Time: đã lưu PIN',
            pinHint: '▲▼◀▶ di chuyển · OK bấm · BACK hủy',
            settingsTitle: 'Cài đặt Screen Time',
            optDaily: 'Giới hạn mỗi ngày',
            optSession: 'Phiên xem riêng…',
            optGrace: 'Cho xem nốt video đang phát',
            optBreakEvery: 'Nghỉ mắt sau',
            optBreakLen: 'Nghỉ trong',
            off: 'Tắt',
            min: '{n} phút',
            upTo: 'tối đa {n} phút',
            addToday: 'Thêm 15 phút cho hôm nay',
            added: 'Screen Time: đã thêm 15 phút cho hôm nay',
            changePin: 'Đổi PIN',
            today: 'Hôm nay: đã xem {used} phút',
            todayOf: 'Hôm nay: đã xem {used}/{limit} phút',
            settingsHint: '▲▼ chọn · ◀▶ hoặc OK đổi · BACK đóng',
            menuHint: '▲▼ chọn · OK xác nhận',
            entrySummary: 'Giới hạn giờ xem cho trẻ'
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

    // getLang is called on every lookup: <html lang> is not there yet when the
    // module starts.
    function create(getLang) {
        return function t(key, vars) {
            var table = STRINGS[getLang()] || STRINGS.en;
            var text = table[key] !== undefined ? table[key] : (STRINGS.en[key] !== undefined ? STRINGS.en[key] : key);
            if (vars) {
                text = text.replace(/\{(\w+)\}/g, function (m, name) { return vars[name] !== undefined ? vars[name] : m; });
            }
            return text;
        };
    }

    ST.i18n = { create: create, pickLang: pickLang, STRINGS: STRINGS };
})(typeof __ST !== 'undefined' ? __ST : module.exports);

// ═══════════════════════════════════════════════════════════════
//  ล็อกอินเจ้าหน้าที่ — ใช้ร่วมกันทั้ง index.html, staff.html, dashboard.html
//  • ครู: ปุ่ม Google (รายชื่ออีเมลอยู่ใน Firestore Rules ไม่อยู่ในโค้ดนี้)
//  • บัญชีจุดรับสมัคร: บัญชีกลางแบบรหัสผ่าน สำหรับคอมโรงเรียน
//  ล็อกอินค้างเฉพาะแท็บ ปิดแท็บ/เบราว์เซอร์แล้วหลุดเอง
// ═══════════════════════════════════════════════════════════════
import {
    initializeAuth, browserSessionPersistence, browserPopupRedirectResolver,
    GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js';
import { collection, query, limit, getDocsFromServer } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';

export const COUNTER_EMAIL = 'counter@recruitstudents2026.firebaseapp.com';

// แคชข้อมูลนักเรียนที่รุ่นเก่าเก็บไว้ในเครื่อง — ลบทิ้ง เพราะเครื่องอาจใช้ร่วมกันหลายคน
export function dropOldCache() {
    ['[DEFAULT]', 'dashboard-2569'].forEach(name => {
        try { indexedDB.deleteDatabase(`firestore/${name}/recruitstudents2026/main`); } catch (e) {}
    });
}

const MESSAGES = {
    'auth/popup-blocked': 'เบราว์เซอร์บล็อกหน้าต่าง Google กรุณาอนุญาตป๊อปอัปแล้วกดอีกครั้ง',
    'auth/popup-closed-by-user': '',
    'auth/cancelled-popup-request': '',
    'auth/unauthorized-domain': 'ยังไม่ได้เพิ่มโดเมนเว็บนี้ใน Firebase Authentication (Authorized domains)',
    'auth/operation-not-allowed': 'ยังไม่ได้เปิดวิธีล็อกอินนี้ใน Firebase Authentication',
    'auth/invalid-credential': 'รหัสผ่านไม่ถูกต้อง',
    'auth/invalid-login-credentials': 'รหัสผ่านไม่ถูกต้อง',
    'auth/wrong-password': 'รหัสผ่านไม่ถูกต้อง',
    'auth/user-not-found': 'ยังไม่ได้สร้างบัญชีจุดรับสมัครใน Firebase',
    'auth/too-many-requests': 'ลองผิดหลายครั้งเกินไป กรุณารอสักครู่',
    'auth/network-request-failed': 'เชื่อมต่ออินเทอร์เน็ตไม่ได้'
};

export function createStaffAuth(app, db) {
    const auth = initializeAuth(app, {
        persistence: browserSessionPersistence,
        popupRedirectResolver: browserPopupRedirectResolver
    });
    const listeners = [];
    let current;            // undefined = กำลังตรวจ, null = ยังไม่ล็อกอิน
    let message = '';

    const emit = () => listeners.forEach(fn => fn(current, message));

    onAuthStateChanged(auth, async user => {
        if (!user) { current = null; emit(); return; }
        try {
            // ตรวจสิทธิ์จริงกับเซิร์ฟเวอร์: อ่านได้ = เป็นเจ้าหน้าที่ตามกฎ
            await getDocsFromServer(query(collection(db, 'admissions'), limit(1)));
        } catch (e) {
            message = e.code === 'permission-denied'
                ? `บัญชี ${user.email} ยังไม่ได้รับสิทธิ์ใช้งานระบบ`
                : 'ตรวจสอบสิทธิ์ไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองใหม่';
            await signOut(auth);
            return;
        }
        const counter = user.providerData.some(p => p.providerId === 'password');
        current = {
            role: counter ? 'counter' : 'teacher',
            name: counter ? 'บัญชีจุดรับสมัคร' : (user.displayName || user.email)
        };
        message = '';
        emit();
    });

    const run = async task => {
        message = '';
        try { await task(); return ''; }
        catch (e) {
            const text = MESSAGES[e.code];
            return text !== undefined ? text : 'เข้าสู่ระบบไม่สำเร็จ: ' + (e.code || e.message);
        }
    };

    const api = {
        onChange(fn) { listeners.push(fn); if (current !== undefined) fn(current, message); },
        loginGoogle: () => run(() => {
            const provider = new GoogleAuthProvider();
            provider.setCustomParameters({ prompt: 'select_account' });
            return signInWithPopup(auth, provider);
        }),
        loginCounter: password => run(() => signInWithEmailAndPassword(auth, COUNTER_EMAIL, password)),
        logout: () => signOut(auth),
        token: () => auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve(''),

        /* วางแบบฟอร์มล็อกอินลงในกล่องที่กำหนด */
        mount(el, { dark = false } = {}) {
            el.innerHTML = `
                <div class="sa-box${dark ? ' sa-dark' : ''}">
                    <button type="button" class="sa-btn sa-google"><b>G</b> เข้าสู่ระบบด้วย Google (ครู)</button>
                    <div class="sa-or">หรือ บัญชีจุดรับสมัคร (คอมโรงเรียน)</div>
                    <form class="sa-form">
                        <input class="sa-input" type="password" placeholder="รหัสผ่านจุดรับสมัคร" autocomplete="current-password" aria-label="รหัสผ่านจุดรับสมัคร">
                        <button type="submit" class="sa-btn sa-counter">เข้าใช้งาน</button>
                    </form>
                    <p class="sa-msg" role="alert"></p>
                </div>`;
            const msg = el.querySelector('.sa-msg'), input = el.querySelector('.sa-input');
            el.querySelector('.sa-google').onclick = async () => { msg.textContent = ''; msg.textContent = await api.loginGoogle(); };
            el.querySelector('.sa-form').onsubmit = async ev => {
                ev.preventDefault();
                if (!input.value) return;
                msg.textContent = 'กำลังตรวจสอบ…';
                msg.textContent = await api.loginCounter(input.value);
                input.value = '';
            };
            api.onChange((info, text) => { if (!info && text) msg.textContent = text; });
        }
    };

    if (!document.getElementById('sa-style')) {
        const style = document.createElement('style');
        style.id = 'sa-style';
        style.textContent = `
            .sa-box{display:flex;flex-direction:column;gap:.7rem;text-align:center}
            .sa-btn{width:100%;min-height:46px;border-radius:12px;font:600 1rem 'Sarabun',sans-serif;cursor:pointer;border:1px solid #d9dde5}
            .sa-google{background:#fff;color:#1f2937}
            .sa-google b{color:#4285f4;font-size:1.15rem;margin-right:.35rem}
            .sa-or{font-size:.82rem;color:#6b7280;margin-top:.4rem}
            .sa-form{display:flex;flex-direction:column;gap:.55rem;margin:0}
            .sa-input{width:100%;min-height:46px;padding:.6rem .9rem;border-radius:12px;border:1.5px solid #d9dde5;font:1rem 'Sarabun',sans-serif;box-sizing:border-box}
            .sa-counter{background:#b8860b;border-color:#b8860b;color:#fff}
            .sa-msg{min-height:1.2em;font-size:.85rem;color:#dc2626;margin:0}
            .sa-dark .sa-or{color:rgba(255,255,255,.7)}
            .sa-dark .sa-input{background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.2);color:#fff}
            .sa-dark .sa-msg{color:#ff8a8a}`;
        document.head.appendChild(style);
    }
    return api;
}

/* กุญแจค้นใบมอบตัว = SHA-256(เลขบัตร|วัน|เดือน|ปีเกิด) — เก็บเป็นรหัส อ่านย้อนเป็นเลขบัตรตรง ๆ ไม่ได้ */
const MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
export async function lookupKey(data) {
    const id = String(data.mt_studentNationalId || '').replace(/\D/g, '');
    const m = String(data.mt_birthMonth || '').trim();
    const month = MONTHS.indexOf(m) > 0 ? MONTHS.indexOf(m) : parseInt(m, 10);
    const day = parseInt(data.mt_birthDay, 10), year = parseInt(data.mt_birthYear, 10);
    if (id.length !== 13 || !day || !month || !year) return '';
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${id}|${day}|${month}|${year}`));
    return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

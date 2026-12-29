// ═══════════════════════════════════════════════════════════════
//  ล็อกอินเจ้าหน้าที่ — ใช้ร่วมกันทั้ง index.html, staff.html, dashboard.html
//  • ครู: ปุ่ม Google (รายชื่ออีเมลอยู่ใน Firestore Rules ไม่อยู่ในโค้ดนี้)
//  • บัญชีจุดรับสมัคร: บัญชีกลางแบบรหัสผ่าน สำหรับคอมโรงเรียน
//  ปกติล็อกอินค้างเฉพาะแท็บ ถ้าติ๊ก "จดจำในเครื่องนี้" จะค้างจนกว่าจะออกจากระบบ
// ═══════════════════════════════════════════════════════════════
import {
    initializeAuth, setPersistence, browserSessionPersistence, browserLocalPersistence, browserPopupRedirectResolver,
    GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js';
import { collection, query, limit, getDocsFromServer, Timestamp } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';

/* ── ดึงข้อมูลผ่าน HTTPS ตรง ──
   ช่องทาง realtime ของ Firestore เปิดช้าและบางเครือข่ายค้างไม่มีกำหนด
   การโหลดครั้งแรกจึงใช้ทางนี้ ส่วน realtime ใช้รับรายการใหม่ภายหลัง */
const DOCS_URL = 'https://firestore.googleapis.com/v1/projects/recruitstudents2026/databases/(default)/documents/';
const fromRest = v =>
    'stringValue' in v ? v.stringValue
    : 'integerValue' in v ? Number(v.integerValue)
    : 'doubleValue' in v ? Number(v.doubleValue)
    : 'booleanValue' in v ? v.booleanValue
    : 'timestampValue' in v ? Timestamp.fromDate(new Date(v.timestampValue))
    : 'mapValue' in v ? fieldsFromRest(v.mapValue.fields)
    : 'arrayValue' in v ? (v.arrayValue.values || []).map(fromRest)
    : null;
const fieldsFromRest = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, fromRest(v)]));

async function restGet(user, path, ms) {
    const call = async fresh => {
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
        try {
            const res = await fetch(DOCS_URL + path, {
                cache: 'no-store', credentials: 'omit', signal: ctl.signal,
                headers: { Authorization: 'Bearer ' + await user.getIdToken(fresh) }
            });
            return { status: res.status, body: res.ok ? await res.json() : null };
        } finally { clearTimeout(timer); }
    };
    let r = await call(false);
    if (r.status === 401) r = await call(true);
    if (!r.body) throw Object.assign(new Error('REST ' + r.status), { code: r.status === 403 ? 'permission-denied' : 'rest-' + r.status });
    return r.body;
}

export const COUNTER_EMAIL = 'counter@recruitstudents2026.firebaseapp.com';

/* "จดจำในเครื่องนี้" — ใช้กับเครื่องส่วนตัวเท่านั้น: ล็อกอินค้าง + เก็บแคชข้อมูลให้เปิดครั้งถัดไปขึ้นทันที */
const REMEMBER = 'sa_remember', VERIFIED = 'sa_verified';
const store = {
    get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
    del: k => { try { localStorage.removeItem(k); } catch (e) {} }
};
export const remembered = () => store.get(REMEMBER) === '1';

// ไม่ได้เลือกจดจำ → ลบแคชข้อมูลนักเรียนในเครื่องทิ้ง เพราะเครื่องอาจใช้ร่วมกันหลายคน
export function dropOldCache() {
    if (remembered()) return;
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
        persistence: remembered() ? browserLocalPersistence : browserSessionPersistence,
        popupRedirectResolver: browserPopupRedirectResolver
    });
    const listeners = [];
    let current;            // undefined = กำลังตรวจ, null = ยังไม่ล็อกอิน
    let message = '';

    const emit = () => listeners.forEach(fn => fn(current, message));

    const forget = () => { store.del(REMEMBER); store.del(VERIFIED); dropOldCache(); };

    // ตรวจสิทธิ์จริงกับเซิร์ฟเวอร์: อ่านได้ = เป็นเจ้าหน้าที่ตามกฎ
    const probe = async user => {
        try { await restGet(user, 'admissions?pageSize=1&mask.fieldPaths=createdAt', 8000); }
        catch (e) {
            if (e.code === 'permission-denied') throw e;
            await Promise.race([
                getDocsFromServer(query(collection(db, 'admissions'), limit(1))),
                new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))
            ]);
        }
    };

    const reject = async (user, e) => {
        message = e.code === 'permission-denied'
            ? `บัญชี ${user.email} ยังไม่ได้รับสิทธิ์ใช้งานระบบ`
            : 'ตรวจสอบสิทธิ์ไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองใหม่';
        await signOut(auth);
    };

    const accept = user => {
        const counter = user.providerData.some(p => p.providerId === 'password');
        current = {
            role: counter ? 'counter' : 'teacher',
            name: counter ? 'บัญชีจุดรับสมัคร' : (user.displayName || user.email)
        };
        message = '';
        emit();
    };

    onAuthStateChanged(auth, async user => {
        if (!user) { current = null; emit(); return; }
        // เครื่องที่จดจำไว้และเคยตรวจผ่านแล้ว → เปิดให้ใช้ทันที แล้วตรวจสิทธิ์ซ้ำเบื้องหลัง
        if (remembered() && store.get(VERIFIED) === user.uid) {
            accept(user);
            probe(user).catch(async e => {
                if (e.code !== 'permission-denied') return;
                forget();
                await signOut(auth);
                location.reload();
            });
            return;
        }
        const t0 = performance.now();
        try { await probe(user); }
        catch (e) { await reject(user, e); return; }
        console.log('[Auth] ตรวจสิทธิ์ใช้เวลา', ((performance.now() - t0) / 1000).toFixed(1), 'วินาที');
        if (remembered()) store.set(VERIFIED, user.uid);
        accept(user);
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
        logout: () => { forget(); return signOut(auth); },
        /* ทั้งคอลเลกชัน เรียงใหม่สุดก่อน → [{ id, data }] */
        async fetchAll(name, ms = 10000) {
            if (!auth.currentUser) throw new Error('ยังไม่ได้ล็อกอิน');
            const rows = [];
            let page = '';
            do {
                const body = await restGet(auth.currentUser,
                    `${name}?pageSize=300&orderBy=${encodeURIComponent('createdAt desc')}${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, ms);
                (body.documents || []).forEach(d => rows.push({ id: d.name.split('/').pop(), data: fieldsFromRest(d.fields) }));
                page = body.nextPageToken || '';
            } while (page);
            return rows;
        },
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
                    <label class="sa-keep"><input type="checkbox"> <span>จดจำการล็อกอินในเครื่องนี้<small>เฉพาะเครื่องส่วนตัว อย่าติ๊กบนเครื่องที่ใช้ร่วมกัน</small></span></label>
                    <p class="sa-msg" role="alert"></p>
                </div>`;
            const msg = el.querySelector('.sa-msg'), input = el.querySelector('.sa-input');
            const keep = el.querySelector('.sa-keep input');
            keep.checked = remembered();
            keep.onchange = () => {
                if (keep.checked) store.set(REMEMBER, '1'); else forget();
                setPersistence(auth, keep.checked ? browserLocalPersistence : browserSessionPersistence).catch(() => {});
            };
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
            .sa-keep{display:flex;gap:.55rem;align-items:flex-start;justify-content:center;text-align:left;font-size:.9rem;color:#374151;cursor:pointer;min-height:44px}
            .sa-keep input{width:18px;height:18px;margin:.15rem 0 0;flex:none}
            .sa-keep small{display:block;font-size:.76rem;color:#6b7280}
            .sa-dark .sa-keep{color:#fff}
            .sa-dark .sa-keep small{color:rgba(255,255,255,.65)}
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

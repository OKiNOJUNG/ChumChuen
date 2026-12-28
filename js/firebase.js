/* ==========================================================================
   CHUMCHUEN HOMEY — SECURE FIREBASE CLOUD FIRESTORE & AES-256 SEED MODULE
   - No Anonymous Auth
   - No Auto-Connect Before Authenticated Login
   - Explicit Offline Mode Persistence Across Reloads
   ========================================================================== */
(function (global) {
  'use strict';

  const {
    toDocId,
    escHtml,
    safeJsonParse,
    getStorageItem,
    setStorageItem,
    data,
    state,
    uiDialog,
    toast
  } = global.core;

  let firebaseApp = null;
  let firestoreDb = null;
  let active = false;
  let syncingFromCloud = false;
  let unsubs = [];
  let lastError = '';
  let renderDebounceTimer = null;

  // Public client Web App configuration (access is strictly gated by Email/Password Auth + Firestore Rules)
  const DEFAULT_FIREBASE_CONFIG = {
    apiKey: 'AIzaSyAosaqbSN4sW0VEs0amm2WQPeQt98xy3aU',
    authDomain: 'chumchuen-42e2c.firebaseapp.com',
    projectId: 'chumchuen-42e2c',
    storageBucket: 'chumchuen-42e2c.firebasestorage.app',
    messagingSenderId: '176810407841',
    appId: '1:176810407841:web:eaa5dd05c29e17eb44bde0'
  };

  const COLLECTION_FIELDS = {
    buildings: ['id', 'name', 'floors'],
    rooms: ['id', 'building', 'floor', 'status'],
    customers: ['id', 'name', 'phone', 'idcard', 'document'],
    bookings: ['id', 'roomId', 'customerId', 'type', 'occupants', 'rentPrice', 'deposit', 'otherCost', 'discount', 'checkInDate', 'checkOutDate', 'nights', 'remarks', 'status'],
    bills: ['id', 'roomId', 'month', 'rent', 'otherCost', 'elec', 'water', 'total', 'status', 'tenantName'],
    config: ['elecRate', 'waterRate', 'monthlyRent', 'dailyRate', 'deposit', 'bankName', 'accName', 'accNo', 'lineId', 'bankName2', 'accName2', 'accNo2', 'lineId2']
  };

  const sanitizeDoc = (col, item) => {
    const allowed = COLLECTION_FIELDS[col];
    if (!allowed || !item || typeof item !== 'object') return item;
    const out = {};
    allowed.forEach((k) => {
      if (item[k] !== undefined) out[k] = item[k];
    });
    if (col === 'buildings') {
      out.floors = Math.min(100, Math.max(1, parseInt(out.floors, 10) || 1));
    }
    if (col === 'bills') {
      if (out.rent !== undefined && out.rent !== null) out.rent = Math.max(0, Number(out.rent) || 0);
      if (out.total !== undefined && out.total !== null) out.total = Math.max(0, Number(out.total) || 0);
      ['elec', 'water'].forEach((m) => {
        if (out[m] && typeof out[m] === 'object') {
          const cleanM = {};
          ['prev', 'curr', 'units', 'rate', 'total'].forEach((mk) => {
            if (out[m][mk] !== undefined && out[m][mk] !== null) {
              cleanM[mk] = Math.max(0, Number(out[m][mk]) || 0);
            }
          });
          out[m] = cleanM;
        }
      });
    }
    if (col === 'config') {
      ['elecRate', 'waterRate', 'monthlyRent', 'dailyRate', 'deposit'].forEach((nk) => {
        if (out[nk] !== undefined) out[nk] = Math.max(0, Number(out[nk]) || 0);
      });
    }
    return out;
  };

  const applyBackupPayload = (json, mode = 'merge') => {
    const cols = ['buildings', 'rooms', 'customers', 'bookings', 'bills'];
    const addedCounts = {};
    cols.forEach((col) => {
      const incoming = Array.isArray(json[col]) ? json[col].map((item) => sanitizeDoc(col, item)) : [];
      if (mode === 'replace') {
        data[col] = incoming;
        addedCounts[col] = incoming.length;
      } else {
        const existingIds = new Set(data[col].map((x) => String(x.id)));
        const existingNames = col === 'buildings' ? new Set(data[col].map((x) => String(x.name || ''))) : null;
        let added = 0;
        incoming.forEach((item) => {
          const dupId = existingIds.has(String(item.id));
          const dupName = existingNames && existingNames.has(String(item.name || ''));
          if (!dupId && !dupName) {
            data[col].push(item);
            existingIds.add(String(item.id));
            if (existingNames) existingNames.add(String(item.name || ''));
            added++;
          }
        });
        addedCounts[col] = added;
      }
    });

    if (json.config && typeof json.config === 'object') {
      if (mode === 'replace') {
        data.config = Object.assign({}, global.core.DEFAULT_CONFIG, json.config);
      } else {
        Object.keys(json.config).forEach((k) => {
          if (data.config[k] === undefined || data.config[k] === '' || data.config[k] === null) {
            data.config[k] = json.config[k];
          }
        });
      }
    }
    reconcileBuildingsFromRooms();
    ['buildings', 'rooms', 'customers', 'bookings', 'bills', 'config'].forEach((k) => {
      global.core.db.save(k, data[k]);
    });
    return addedCounts;
  };

  const getSavedConfigObj = () => {
    const raw = getStorageItem('firebase_config');
    if (!raw) return Object.assign({}, DEFAULT_FIREBASE_CONFIG);
    const obj = safeJsonParse(raw, null);
    if (!obj || typeof obj !== 'object') return Object.assign({}, DEFAULT_FIREBASE_CONFIG);
    if (obj.disabled) return obj;
    if (!(obj.apiKey || '').trim() && !(obj.projectId || '').trim()) {
      return Object.assign({}, DEFAULT_FIREBASE_CONFIG);
    }
    return obj;
  };

  const hasValidCloudConfig = () => {
    const cfg = getSavedConfigObj();
    if (!cfg || cfg.disabled) return false;
    return Boolean((cfg.apiKey || '').trim() && (cfg.projectId || '').trim());
  };

  const updateBadge = (isOnline, labelText) => {
    const dot = document.getElementById('cloudStatusDot');
    const label = document.getElementById('cloudStatusText');
    const badgeCard = document.getElementById('cloudStatusBadgeCard');
    const textCard = document.getElementById('cloudStatusTextCard');
    const errBox = document.getElementById('cloudErrorAlert');

    const text = labelText || (isOnline ? 'ออนไลน์' : 'บนเครื่องนี้');
    let dotStyle = 'background: var(--accent-maintenance);';
    let badgeClass = 'status-badge status-maintenance';

    if (isOnline) {
      dotStyle = 'background: var(--accent-success);';
      badgeClass = 'status-badge status-available';
    } else if (text.includes('กำลัง')) {
      dotStyle = 'background: var(--accent-warning);';
      badgeClass = 'status-badge status-booked';
    } else if (text.includes('ผิดพลาด')) {
      dotStyle = 'background: var(--accent-danger);';
      badgeClass = 'status-badge status-unpaid';
    }

    if (dot) dot.setAttribute('style', `width:9px;height:9px;border-radius:50%;display:inline-block;${dotStyle}`);
    if (label) label.textContent = text;
    if (badgeCard) badgeCard.className = badgeClass;
    if (textCard) textCard.textContent = text;

    if (errBox) {
      if (lastError) {
        errBox.classList.remove('d-none');
        errBox.textContent = `สาเหตุล่าสุด: ${lastError}`;
      } else {
        errBox.classList.add('d-none');
        errBox.textContent = '';
      }
    }
  };

  const unsubscribeAll = () => {
    unsubs.forEach((fn) => {
      try { fn(); } catch (_) {}
    });
    unsubs = [];
  };

  const ensureFirebaseApp = async () => {
    lastError = '';
    if (typeof global.firebase === 'undefined') {
      lastError = 'โหลดตัวเชื่อมต่อไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ต';
      updateBadge(false, 'ไม่พร้อมใช้งาน');
      return false;
    }
    const cfg = getSavedConfigObj();
    if (!cfg || cfg.disabled || !(cfg.apiKey || '').trim() || !(cfg.projectId || '').trim()) {
      lastError = cfg && cfg.disabled
        ? ''
        : 'ยังไม่ได้ตั้งค่าการเชื่อมต่อเซิร์ฟเวอร์';
      updateBadge(false, 'บนเครื่องนี้');
      return false;
    }

    try {
      if (!global.firebase.apps.length) {
        firebaseApp = global.firebase.initializeApp(cfg);
      } else {
        const existing = global.firebase.app();
        if (existing.options.apiKey !== cfg.apiKey || existing.options.projectId !== cfg.projectId) {
          unsubscribeAll();
          await existing.delete();
          firebaseApp = global.firebase.initializeApp(cfg);
        } else {
          firebaseApp = existing;
        }
      }
      firestoreDb = global.firebase.firestore();
      try {
        await firestoreDb.enablePersistence({ synchronizeTabs: true });
      } catch (_) {}
      return true;
    } catch (err) {
      lastError = err.message || String(err);
      active = false;
      updateBadge(false, 'เชื่อมต่อผิดพลาด');
      return false;
    }
  };

  const scheduleViewRender = () => {
    clearTimeout(renderDebounceTimer);
    renderDebounceTimer = setTimeout(() => {
      // Do not overwrite user input while actively typing inside utilities meter view
      const activeEl = document.activeElement;
      if (
        state.currentView === 'utilities' &&
        activeEl &&
        activeEl.closest &&
        activeEl.closest('#view-utilities')
      ) {
        return;
      }
      if (global.app && typeof global.app.renderCurrentView === 'function') {
        global.app.renderCurrentView();
      }
    }, 150);
  };

  const reconcileBuildingsFromRooms = () => {
    if (!Array.isArray(data.rooms) || data.rooms.length === 0) return;
    const byName = new Map();
    data.buildings.forEach((b) => {
      if (b && b.name) byName.set(String(b.name), b);
    });
    let changed = false;
    data.rooms.forEach((r, idx) => {
      const bName = String((r && r.building) || '').trim();
      if (!bName) return;
      const fl = Math.max(1, parseInt(r.floor, 10) || 1);
      if (!byName.has(bName)) {
        const created = { id: Date.now() + idx, name: bName, floors: fl };
        data.buildings.push(created);
        byName.set(bName, created);
        changed = true;
      } else {
        const existing = byName.get(bName);
        if (fl > (Number(existing.floors) || 1)) {
          existing.floors = fl;
          changed = true;
        }
      }
    });
    if (changed) {
      setStorageItem('buildings', JSON.stringify(data.buildings));
    }
  };

  const setupRealtimeListeners = () => {
    if (!firestoreDb) return;
    unsubscribeAll();

    ['buildings', 'rooms', 'customers', 'bookings', 'bills'].forEach((col) => {
      const unsub = firestoreDb.collection(col).onSnapshot(
        (snapshot) => {
          // Never wipe existing local data when a cloud collection has not been populated yet
          if (snapshot.empty) {
            if (col === 'buildings') reconcileBuildingsFromRooms();
            return;
          }
          const list = [];
          snapshot.forEach((doc) => list.push(doc.data()));
          if (list.length > 0) {
            syncingFromCloud = true;
            data[col] = list;
            setStorageItem(col, JSON.stringify(list));
            if (col === 'rooms' || col === 'buildings') {
              reconcileBuildingsFromRooms();
            }
            syncingFromCloud = false;
            scheduleViewRender();
          }
        },
        (err) => {
          lastError = `ซิงค์ข้อมูล ${col} ไม่สำเร็จ: ${err.message}`;
          updateBadge(false, 'สิทธิ์/ซิงค์ผิดพลาด');
          toast('ซิงค์ข้อมูลไม่สำเร็จ', `ไม่สามารถอ่าน ${col} ได้ กรุณาตรวจสอบสิทธิ์บัญชี`, 'warning');
        }
      );
      unsubs.push(unsub);
    });

    const unsubConf = firestoreDb.collection('config').doc('general').onSnapshot(
      (doc) => {
        if (doc.exists) {
          syncingFromCloud = true;
          data.config = Object.assign({}, global.core.DEFAULT_CONFIG, doc.data() || {});
          setStorageItem('config', JSON.stringify(data.config));
          syncingFromCloud = false;
          scheduleViewRender();
        }
      },
      (err) => {
        lastError = `ซิงค์การตั้งค่าไม่สำเร็จ: ${err.message}`;
        updateBadge(false, 'สิทธิ์/ซิงค์ผิดพลาด');
      }
    );
    unsubs.push(unsubConf);
  };

  const mapAuthError = (err) => {
    const code = (err && err.code) || '';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
      return 'อีเมลหรือรหัสผ่านไม่ถูกต้อง';
    }
    if (code === 'auth/invalid-email') return 'รูปแบบอีเมลไม่ถูกต้อง';
    if (code === 'auth/too-many-requests') return 'ลองเข้าสู่ระบบผิดหลายครั้ง กรุณารอสักครู่';
    if (code === 'auth/operation-not-allowed') return 'ยังไม่ได้เปิด Email/Password Authentication ใน Firebase Console';
    if (code === 'auth/unauthorized-domain') return `โดเมน ${location.hostname} ยังไม่ได้รับอนุญาตใน Firebase Console`;
    if (code === 'auth/api-key-not-valid' || code === 'auth/invalid-api-key') return 'Firebase apiKey ไม่ถูกต้อง';
    return (err && err.message) || 'เข้าสู่ระบบ Cloud ไม่สำเร็จ';
  };

  const resolveUserRole = async (user) => {
    const tokenResult = await user.getIdTokenResult(true);
    const claims = tokenResult.claims || {};
    if (claims.admin === true || claims.role === 'admin') return 'admin';
    if (claims.role === 'staff' || claims.role === 'manager') return 'user';
    if (firestoreDb) {
      try {
        const snap = await firestoreDb.collection('staff').doc(user.uid).get();
        if (snap.exists) {
          const role = (snap.data() || {}).role;
          if (role === 'admin') return 'admin';
          if (role === 'staff' || role === 'manager') return 'user';
        }
      } catch (_) {}
    }
    return null;
  };

  const signInWithEmail = async (email, password) => {
    const ready = await ensureFirebaseApp();
    if (!ready) return { ok: false, error: lastError || 'ยังไม่ได้ตั้งค่า Firebase Config' };
    try {
      updateBadge(false, 'กำลังยืนยันตัวตน...');
      const cred = await global.firebase.auth().signInWithEmailAndPassword(email, password);
      const resolvedRole = await resolveUserRole(cred.user);

      if (!resolvedRole) {
        await global.firebase.auth().signOut();
        lastError = 'บัญชีนี้ยังไม่ได้รับสิทธิ์เข้าใช้งาน กรุณาติดต่อผู้ดูแลระบบ';
        updateBadge(false, 'ไม่มีสิทธิ์เข้าถึง');
        return { ok: false, error: lastError };
      }

      active = true;
      lastError = '';
      updateBadge(true, 'ออนไลน์');
      setupRealtimeListeners();
      return { ok: true, role: resolvedRole, email: cred.user.email || email };
    } catch (err) {
      lastError = mapAuthError(err);
      active = false;
      updateBadge(false, 'เชื่อมต่อผิดพลาด');
      return { ok: false, error: lastError };
    }
  };

  const resumeAuthenticatedSession = async () => {
    if (state.authMode !== 'cloud' || !hasValidCloudConfig()) {
      updateBadge(false, 'บนเครื่องนี้');
      return false;
    }
    const ready = await ensureFirebaseApp();
    if (!ready) return false;

    return new Promise((resolve) => {
      const unsubAuth = global.firebase.auth().onAuthStateChanged(async (user) => {
        unsubAuth();
        if (!user || user.isAnonymous) {
          active = false;
          updateBadge(false, 'ต้องยืนยันตัวตนใหม่');
          resolve(false);
          return;
        }
        try {
          const resolvedRole = await resolveUserRole(user);
          if (!resolvedRole) {
            await global.firebase.auth().signOut();
            active = false;
            updateBadge(false, 'ไม่มีสิทธิ์ Cloud');
            resolve(false);
            return;
          }
          state.userRole = resolvedRole;
          state.userEmail = user.email || '';
          active = true;
          updateBadge(true, 'ออนไลน์');
          setupRealtimeListeners();
          resolve(true);
        } catch (err) {
          lastError = err.message || String(err);
          active = false;
          updateBadge(false, 'เชื่อมต่อผิดพลาด');
          resolve(false);
        }
      });
    });
  };

  const signOutCloud = async () => {
    unsubscribeAll();
    active = false;
    try {
      if (typeof global.firebase !== 'undefined' && global.firebase.apps.length && global.firebase.auth) {
        await global.firebase.auth().signOut();
      }
    } catch (_) {}
    updateBadge(false, 'บนเครื่องนี้');
  };

  const syncCollection = async (k, v) => {
    if (!active || !firestoreDb || k === 'inquiries') return;
    try {
      if (k === 'config') {
        const cleanCfg = sanitizeDoc('config', v);
        if (!cleanCfg.bankName || !cleanCfg.accName || !cleanCfg.accNo) return;
        await firestoreDb.collection('config').doc('general').set(cleanCfg, { merge: true });
        return;
      }
      if (Array.isArray(v)) {
        const chunkSize = 400;
        for (let i = 0; i < v.length; i += chunkSize) {
          const batch = firestoreDb.batch();
          v.slice(i, i + chunkSize).forEach((item) => {
            batch.set(firestoreDb.collection(k).doc(toDocId(item.id)), sanitizeDoc(k, item), { merge: true });
          });
          await batch.commit();
        }
      }
    } catch (err) {
      lastError = `บันทึก ${k} ไม่สำเร็จ: ${err.message}`;
      toast('ซิงค์ข้อมูลขัดข้อง', `บันทึก ${k} ลงเครื่องแล้ว แต่ส่งขึ้นเซิร์ฟเวอร์ไม่สำเร็จ`, 'warning');
    }
  };

  const deleteDoc = async (col, id) => {
    if (!active || !firestoreDb) return;
    try {
      await firestoreDb.collection(col).doc(toDocId(id)).delete();
    } catch (err) {
      lastError = `ลบข้อมูล ${col}/${id} บน Cloud ไม่สำเร็จ: ${err.message}`;
      toast('ลบข้อมูลบน Cloud ไม่สำเร็จ', 'ลบในเครื่องแล้ว แต่ไม่สามารถลบบน Cloud ได้', 'warning');
    }
  };

  const parseFirebaseConfigInput = (raw) => {
    const cleaned = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) {
      throw new Error('กรุณาวางอ็อบเจกต์ JSON ที่มีปีกกา { ... }');
    }
    const jsonPart = cleaned.substring(firstBrace, lastBrace + 1);
    let obj;
    try {
      obj = JSON.parse(jsonPart);
    } catch (_) {
      const normalized = jsonPart
        .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
        .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, '"$1"')
        .replace(/,\s*([}\]])/g, '$1');
      obj = JSON.parse(normalized);
    }
    obj.apiKey = (obj.apiKey || '').trim();
    obj.projectId = (obj.projectId || '').trim();
    if (!obj.apiKey || !obj.projectId) {
      throw new Error('Config ต้องมีทั้ง apiKey และ projectId');
    }
    delete obj.disabled;
    return obj;
  };

  const openConfigModal = () => {
    if (state.userRole && state.userRole !== 'admin') {
      return uiDialog.alert('ไม่มีสิทธิ์เข้าถึง', 'การตั้งค่า Cloud เฉพาะผู้ดูแลระบบเท่านั้น', 'warning');
    }
    const cfg = getSavedConfigObj();
    const input = document.getElementById('firebaseConfigInput');
    if (input) {
      input.value = cfg && !cfg.disabled ? JSON.stringify(cfg, null, 2) : '';
    }
    const errEl = document.getElementById('firebaseConfigError');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('d-none');
    }
    updateBadge(active);
    const modalEl = document.getElementById('firebaseConfigModal');
    if (modalEl && global.bootstrap) {
      global.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
  };

  const saveConfigFromModal = async () => {
    const input = document.getElementById('firebaseConfigInput');
    const errEl = document.getElementById('firebaseConfigError');
    const raw = (input ? input.value : '').trim();

    if (!raw) {
      if (errEl) {
        errEl.textContent = 'กรุณาวางค่า firebaseConfig JSON ก่อนบันทึก';
        errEl.classList.remove('d-none');
      }
      return;
    }

    try {
      const cfg = parseFirebaseConfigInput(raw);
      if (errEl) errEl.classList.add('d-none');
      setStorageItem('firebase_config', JSON.stringify(cfg, null, 2));
      const modalEl = document.getElementById('firebaseConfigModal');
      if (modalEl && global.bootstrap) global.bootstrap.Modal.getInstance(modalEl)?.hide();
      lastError = '';
      updateBadge(false, 'พร้อมเข้าสู่ระบบออนไลน์');
      toast('บันทึกการตั้งค่าแล้ว', 'เข้าสู่ระบบด้วยอีเมลและรหัสผ่านเพื่อใช้งานออนไลน์', 'success');
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove('d-none');
      }
    }
  };

  const disconnect = async () => {
    const confirmed = await uiDialog.confirm(
      'สลับเป็นโหมดใช้งานบนเครื่องนี้?',
      'ระบบจะหยุดซิงค์ออนไลน์และเก็บข้อมูลไว้บนเครื่องนี้เท่านั้น',
      'ยืนยัน',
      'warning',
      false
    );
    if (!confirmed) return;

    await signOutCloud();
    setStorageItem('firebase_config', JSON.stringify({ disabled: true }));
    lastError = '';
    updateBadge(false, 'บนเครื่องนี้');
    const modalEl = document.getElementById('firebaseConfigModal');
    if (modalEl && global.bootstrap) global.bootstrap.Modal.getInstance(modalEl)?.hide();
    toast('เปลี่ยนโหมดเรียบร้อย', 'ระบบทำงานแบบเก็บข้อมูลบนเครื่องนี้เท่านั้น', 'info');
  };

  const uploadLocalToCloud = async () => {
    if (!active || !firestoreDb) {
      return uiDialog.alert(
        'ยังไม่ได้เข้าสู่ระบบ Cloud',
        'กรุณาตั้งค่า Firebase Config และเข้าสู่ระบบด้วยบัญชี Email/Password ที่มีสิทธิ์ Admin ก่อนอัปโหลด',
        'warning'
      );
    }
    const totalCount =
      data.buildings.length + data.rooms.length + data.customers.length +
      data.bookings.length + data.bills.length + 1;

    const confirmed = await uiDialog.confirm(
      'ยืนยันอัปโหลดข้อมูลขึ้น Cloud?',
      `จะบันทึกข้อมูลทั้งหมด ${totalCount} รายการจากเครื่องนี้ขึ้น Cloud Firestore`,
      'ยืนยันอัปโหลด',
      'question',
      false
    );
    if (!confirmed) return;

    uiDialog.loading('กำลังอัปโหลดข้อมูล...', `กำลังประมวลผลทั้งหมด ${totalCount} รายการ`);
    try {
      reconcileBuildingsFromRooms();
      const ops = [];
      ['buildings', 'rooms', 'customers', 'bookings', 'bills'].forEach((col) => {
        data[col].forEach((item) => {
          ops.push({ ref: firestoreDb.collection(col).doc(toDocId(item.id)), data: sanitizeDoc(col, item) });
        });
      });
      const cleanCfg = sanitizeDoc('config', data.config);
      if (cleanCfg.bankName && cleanCfg.accName && cleanCfg.accNo) {
        ops.push({ ref: firestoreDb.collection('config').doc('general'), data: cleanCfg });
      }

      const chunkSize = 400;
      for (let i = 0; i < ops.length; i += chunkSize) {
        const batch = firestoreDb.batch();
        ops.slice(i, i + chunkSize).forEach((op) => batch.set(op.ref, op.data, { merge: true }));
        await batch.commit();
      }
      uiDialog.close();
      await uiDialog.alert('อัปโหลดสำเร็จ', `บันทึกข้อมูล ${ops.length} รายการขึ้นเซิร์ฟเวอร์เรียบร้อยแล้ว`, 'success');
    } catch (err) {
      uiDialog.close();
      await uiDialog.alert('อัปโหลดไม่สำเร็จ', err.message || 'ตรวจสอบสิทธิ์ผู้ใช้และข้อมูลก่อนลองใหม่', 'error');
    }
  };

  const ensureWebCrypto = () => {
    if (!global.crypto || !global.crypto.subtle) {
      throw new Error('เบราว์เซอร์ปิดใช้งานการเข้ารหัส AES-256 บน HTTP กรุณาเปิดเว็บผ่าน HTTPS หรือ localhost');
    }
  };

  const decryptSeedPayload = async (seed, password) => {
    ensureWebCrypto();
    if (!seed || !seed.ciphertext || !seed.salt || !seed.iv) {
      throw new Error('รูปแบบไฟล์สำรองเข้ารหัสไม่ถูกต้อง');
    }
    const saltBytes = Uint8Array.from(atob(seed.salt), (c) => c.charCodeAt(0));
    const ivBytes = Uint8Array.from(atob(seed.iv), (c) => c.charCodeAt(0));
    const cipherBytes = Uint8Array.from(atob(seed.ciphertext), (c) => c.charCodeAt(0));

    const passKey = await global.crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const aesKey = await global.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: seed.iterations || 100000, hash: 'SHA-256' },
      passKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    try {
      const decrypted = await global.crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, aesKey, cipherBytes);
      return JSON.parse(new TextDecoder().decode(decrypted));
    } catch (_) {
      throw new Error('รหัสผ่านไม่ถูกต้อง หรือไฟล์ถูกแก้ไข');
    }
  };

  const encryptDataPayload = async (obj, password) => {
    ensureWebCrypto();
    const saltBytes = global.crypto.getRandomValues(new Uint8Array(16));
    const ivBytes = global.crypto.getRandomValues(new Uint8Array(12));
    const passKey = await global.crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const aesKey = await global.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
      passKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const plainBytes = new TextEncoder().encode(JSON.stringify(obj));
    const encryptedBuffer = await global.crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivBytes }, aesKey, plainBytes);
    const toB64 = (buf) => {
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    };
    return {
      version: 1,
      algorithm: 'AES-GCM-256',
      kdf: 'PBKDF2-SHA256',
      iterations: 100000,
      salt: toB64(saltBytes),
      iv: toB64(ivBytes),
      ciphertext: toB64(encryptedBuffer)
    };
  };

  const importEncryptedSeedFile = async (input) => {
    const file = input && input.files ? input.files[0] : null;
    if (!file) return;
    const text = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = (e) => resolve(e.target.result);
      r.onerror = () => reject(new Error('อ่านไฟล์ไม่สำเร็จ'));
      r.readAsText(file);
    }).catch((err) => {
      uiDialog.alert('อ่านไฟล์ไม่สำเร็จ', err.message, 'error');
      return null;
    });
    input.value = '';
    if (!text) return;

    let seedObj;
    try {
      const firstBrace = text.indexOf('{');
      const lastBrace = text.lastIndexOf('}');
      if (firstBrace === -1 || lastBrace <= firstBrace) throw new Error('ไม่พบข้อมูลเข้ารหัสในไฟล์');
      seedObj = JSON.parse(text.slice(firstBrace, lastBrace + 1));
    } catch (err) {
      return uiDialog.alert('ไฟล์ไม่ถูกต้อง', err.message, 'error');
    }

    const pass = await uiDialog.promptPassword(
      'ถอดรหัสไฟล์สำรอง',
      'กรอกรหัสผ่านสำหรับถอดรหัสไฟล์สำรองที่เลือก',
      'รหัสผ่านถอดรหัส',
      'ถอดรหัสและนำเข้า'
    );
    if (!pass) return;

    uiDialog.loading('กำลังถอดรหัสข้อมูล...', 'กำลังตรวจสอบความถูกต้องของไฟล์สำรอง');
    try {
      const decrypted = await decryptSeedPayload(seedObj, pass);
      uiDialog.close();
      const mode = await chooseImportMode(file.name);
      if (!mode) return;
      const added = applyBackupPayload(decrypted, mode);
      await uiDialog.alert(
        'นำเข้าข้อมูลสำเร็จ',
        mode === 'merge'
          ? `ผสานข้อมูลเพิ่มแล้ว: อาคาร +${added.buildings}, ห้อง +${added.rooms}, ผู้เช่า +${added.customers}, สัญญา +${added.bookings}, บิล +${added.bills}`
          : `แทนที่ข้อมูลสำเร็จ: ห้อง ${data.rooms.length}, ผู้เช่า ${data.customers.length}, บิล ${data.bills.length} รายการ`,
        'success'
      );
      if (global.app) global.app.renderCurrentView();
    } catch (err) {
      uiDialog.close();
      await uiDialog.alert('ถอดรหัสไม่สำเร็จ', escHtml(err.message), 'error');
    }
  };

  const chooseImportMode = async (fileName) => {
    if (typeof global.Swal === 'undefined') {
      return global.confirm(`นำเข้าไฟล์ "${fileName}" แบบผสานข้อมูลที่ขาดหรือไม่?`) ? 'merge' : null;
    }
    const res = await global.Swal.fire({
      title: 'เลือกรูปแบบการนำเข้าไฟล์สำรอง',
      text: `ไฟล์: ${fileName} — แนะนำ "ผสานเฉพาะที่ขาด" เพื่อเก็บห้อง/ผู้เช่าล่าสุดไว้ และเติมประวัติบิลกับอาคารที่ยังไม่มี`,
      icon: 'question',
      showDenyButton: true,
      showCancelButton: true,
      confirmButtonText: 'ผสานเฉพาะที่ขาด (แนะนำ)',
      denyButtonText: 'แทนที่ทั้งหมด',
      cancelButtonText: 'ยกเลิก',
      buttonsStyling: false,
      customClass: {
        popup: 'glass-swal',
        confirmButton: 'btn btn-primary px-3 me-2',
        denyButton: 'btn btn-outline-danger px-3 me-2',
        cancelButton: 'btn btn-surface px-3'
      }
    });
    if (res.isConfirmed) return 'merge';
    if (res.isDenied) return 'replace';
    return null;
  };

  const exportEncryptedSeed = async () => {
    const pass = await uiDialog.promptPassword(
      'ส่งออกไฟล์สำรองแบบเข้ารหัส',
      'กำหนดรหัสผ่านสำหรับเข้ารหัส AES-256-GCM (ควรยาวอย่างน้อย 8 ตัวอักษร)',
      'กำหนดรหัสผ่านเข้ารหัส',
      'เข้ารหัสและดาวน์โหลด'
    );
    if (!pass) return;

    uiDialog.loading('กำลังเข้ารหัสข้อมูล...', 'กำลังสร้างไฟล์สำรองเข้ารหัส AES-256-GCM');
    try {
      const payload = await encryptDataPayload({
        buildings: data.buildings,
        rooms: data.rooms,
        customers: data.customers,
        bookings: data.bookings,
        bills: data.bills,
        config: data.config
      }, pass);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chumchuen_encrypted_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      uiDialog.close();
      toast('ส่งออกสำเร็จ', 'ดาวน์โหลดไฟล์สำรองเข้ารหัสเรียบร้อยแล้ว', 'success');
    } catch (err) {
      uiDialog.close();
      await uiDialog.alert('เข้ารหัสไม่สำเร็จ', err.message, 'error');
    }
  };

  global.cloud = {
    isActive: () => active,
    isSyncing: () => syncingFromCloud,
    hasValidCloudConfig,
    getLastError: () => lastError,
    reconcileBuildingsFromRooms,
    applyBackupPayload,
    chooseImportMode,
    updateBadge,
    signInWithEmail,
    resumeAuthenticatedSession,
    signOutCloud,
    syncCollection,
    deleteDoc,
    openConfigModal,
    saveConfigFromModal,
    disconnect,
    uploadLocalToCloud,
    importEncryptedSeedFile,
    exportEncryptedSeed
  };
})(window);

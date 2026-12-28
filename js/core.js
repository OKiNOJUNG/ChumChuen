/* ==========================================================================
   CHUMCHUEN HOMEY — CORE UTILITIES, STORAGE, DIALOGS & MEDIA HELPERS
   ========================================================================== */
(function (global) {
  'use strict';

  const STORAGE_PREFIX = 'chumchuen_';
  const LEGACY_PREFIX = 'hommy_';

  const DEFAULT_CONFIG = {
    elecRate: 8,
    waterRate: 18,
    monthlyRent: 3500,
    dailyRate: 500,
    deposit: 500,
    bankName: '',
    accName: '',
    accNo: '',
    lineId: '',
    secondaryRule: '',
    bankName2: '',
    accName2: '',
    accNo2: '',
    lineId2: ''
  };

  const toDocId = (id) => encodeURIComponent(String(id)).replace(/\//g, '_SLASH_');

  const escHtml = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));

  const escJs = (s) =>
    String(s ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n');

  const safeJsonParse = (raw, fallback) => {
    try {
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch (_) {
      return fallback;
    }
  };

  const getStorageItem = (key) => {
    const modern = localStorage.getItem(STORAGE_PREFIX + key);
    const legacy = localStorage.getItem(LEGACY_PREFIX + key);
    if (modern !== null && modern !== '' && modern !== '[]' && modern !== '{}') return modern;
    if (legacy !== null && legacy !== '' && legacy !== '[]' && legacy !== '{}') return legacy;
    return modern !== null ? modern : legacy;
  };

  const setStorageItem = (key, value) => {
    localStorage.setItem(STORAGE_PREFIX + key, value);
    if (value && value !== '[]' && value !== '{}') {
      localStorage.removeItem(LEGACY_PREFIX + key);
    }
  };

  const removeStorageItem = (key) => {
    localStorage.removeItem(STORAGE_PREFIX + key);
    localStorage.removeItem(LEGACY_PREFIX + key);
  };

  const db = {
    load: (k) => {
      const val = safeJsonParse(getStorageItem(k) || '[]', []);
      return Array.isArray(val) ? val : [];
    },
    obj: (k) => {
      const val = safeJsonParse(getStorageItem(k) || '{}', {});
      return val && typeof val === 'object' && !Array.isArray(val) ? val : {};
    },
    save: (k, v) => {
      setStorageItem(k, JSON.stringify(v));
      if (global.cloud && global.cloud.isActive() && !global.cloud.isSyncing()) {
        global.cloud.syncCollection(k, v);
      }
    }
  };

  const soundFX = {
    ctx: null,
    enabled: getStorageItem('sound') !== 'false',
    _lastPlayedAt: 0,
    init: () => {
      if (!soundFX.ctx) {
        const AudioContext = global.AudioContext || global.webkitAudioContext;
        if (AudioContext) soundFX.ctx = new AudioContext();
      }
      if (soundFX.ctx && soundFX.ctx.state === 'suspended') {
        soundFX.ctx.resume().catch(() => {});
      }
    },
    _canPlay: () => {
      const now = Date.now();
      if (!soundFX.enabled || now - soundFX._lastPlayedAt < 60) return false;
      soundFX._lastPlayedAt = now;
      return true;
    },
    click: () => {
      if (!soundFX._canPlay()) return;
      try {
        soundFX.init();
        if (!soundFX.ctx) return;
        const osc = soundFX.ctx.createOscillator();
        const gain = soundFX.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(520, soundFX.ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(260, soundFX.ctx.currentTime + 0.035);
        gain.gain.setValueAtTime(0.05, soundFX.ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0.001, soundFX.ctx.currentTime + 0.035);
        osc.connect(gain);
        gain.connect(soundFX.ctx.destination);
        osc.start();
        osc.stop(soundFX.ctx.currentTime + 0.035);
      } catch (_) {}
    },
    success: () => {
      if (!soundFX._canPlay()) return;
      try {
        soundFX.init();
        if (!soundFX.ctx) return;
        [523.25, 659.25, 783.99].forEach((freq, i) => {
          const osc = soundFX.ctx.createOscillator();
          const gain = soundFX.ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, soundFX.ctx.currentTime + i * 0.06);
          gain.gain.setValueAtTime(0.07, soundFX.ctx.currentTime + i * 0.06);
          gain.gain.exponentialRampToValueAtTime(0.001, soundFX.ctx.currentTime + i * 0.06 + 0.22);
          osc.connect(gain);
          gain.connect(soundFX.ctx.destination);
          osc.start(soundFX.ctx.currentTime + i * 0.06);
          osc.stop(soundFX.ctx.currentTime + i * 0.06 + 0.22);
        });
      } catch (_) {}
    },
    warning: () => {
      if (!soundFX._canPlay()) return;
      try {
        soundFX.init();
        if (!soundFX.ctx) return;
        [340, 260].forEach((freq, i) => {
          const osc = soundFX.ctx.createOscillator();
          const gain = soundFX.ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(freq, soundFX.ctx.currentTime + i * 0.09);
          gain.gain.setValueAtTime(0.05, soundFX.ctx.currentTime + i * 0.09);
          gain.gain.exponentialRampToValueAtTime(0.001, soundFX.ctx.currentTime + i * 0.09 + 0.18);
          osc.connect(gain);
          gain.connect(soundFX.ctx.destination);
          osc.start(soundFX.ctx.currentTime + i * 0.09);
          osc.stop(soundFX.ctx.currentTime + i * 0.09 + 0.18);
        });
      } catch (_) {}
    }
  };

  const haptic = {
    tap: () => { if (navigator.vibrate) navigator.vibrate(18); },
    success: () => { if (navigator.vibrate) navigator.vibrate([25, 35, 60]); },
    warning: () => { if (navigator.vibrate) navigator.vibrate([45, 45, 45]); }
  };

  const uiDialog = {
    _hasSwal: () => typeof global.Swal !== 'undefined',
    alert: (title, text, icon = 'info', html = null) => {
      if (icon === 'success') { soundFX.success(); haptic.success(); }
      else if (icon === 'error' || icon === 'warning') { soundFX.warning(); haptic.warning(); }
      if (!uiDialog._hasSwal()) {
        global.alert(`${title}\n${text || ''}`);
        return Promise.resolve({ isConfirmed: true });
      }
      const opts = {
        title,
        icon,
        confirmButtonText: 'ตกลง',
        buttonsStyling: false,
        customClass: {
          popup: 'glass-swal',
          confirmButton: 'btn btn-primary px-4'
        }
      };
      if (html) opts.html = html;
      else opts.text = text;
      return global.Swal.fire(opts);
    },
    confirm: async (title, text, confirmText = 'ยืนยัน', icon = 'warning', danger = true, html = null) => {
      soundFX.warning();
      haptic.warning();
      if (!uiDialog._hasSwal()) {
        return global.confirm(`${title}\n${text || ''}`);
      }
      const opts = {
        title,
        icon,
        showCancelButton: true,
        confirmButtonText: confirmText,
        cancelButtonText: 'ยกเลิก',
        reverseButtons: true,
        buttonsStyling: false,
        customClass: {
          popup: 'glass-swal',
          confirmButton: danger ? 'btn btn-danger px-4 ms-2' : 'btn btn-primary px-4 ms-2',
          cancelButton: 'btn btn-surface px-4'
        }
      };
      if (html) opts.html = html;
      else opts.text = text;
      const result = await global.Swal.fire(opts);
      return Boolean(result && result.isConfirmed);
    },
    loading: (title, html = '') => {
      if (!uiDialog._hasSwal()) return;
      global.Swal.fire({
        title,
        html,
        allowOutsideClick: false,
        allowEscapeKey: false,
        showConfirmButton: false,
        buttonsStyling: false,
        customClass: { popup: 'glass-swal' },
        didOpen: () => global.Swal.showLoading()
      });
    },
    close: () => {
      if (uiDialog._hasSwal() && global.Swal.isVisible()) {
        global.Swal.close();
      }
    },
    promptPassword: async (title, html, placeholder, confirmText) => {
      if (!uiDialog._hasSwal()) {
        return global.prompt(title) || null;
      }
      const res = await global.Swal.fire({
        title,
        html,
        input: 'password',
        inputPlaceholder: placeholder,
        inputValue: '',
        showCancelButton: true,
        confirmButtonText: confirmText,
        cancelButtonText: 'ยกเลิก',
        reverseButtons: true,
        buttonsStyling: false,
        customClass: {
          popup: 'glass-swal',
          confirmButton: 'btn btn-primary px-4 ms-2',
          cancelButton: 'btn btn-surface px-4'
        }
      });
      return res.isConfirmed && res.value ? res.value : null;
    }
  };

  const toast = (title, message, type = 'info') => {
    if (type === 'success') { soundFX.success(); haptic.success(); }
    else if (type === 'error' || type === 'warning') { soundFX.warning(); haptic.warning(); }

    const container = document.getElementById('toastContainer');
    if (!container) return;

    const iconMap = {
      success: '<i class="fas fa-check-circle text-success-ink" aria-hidden="true"></i>',
      error: '<i class="fas fa-exclamation-triangle text-danger-ink" aria-hidden="true"></i>',
      warning: '<i class="fas fa-exclamation-circle text-warning-ink" aria-hidden="true"></i>',
      info: '<i class="fas fa-info-circle text-primary-ink" aria-hidden="true"></i>'
    };

    const el = document.createElement('div');
    el.className = 'app-toast';
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.innerHTML = `
      <span class="mt-1">${iconMap[type] || iconMap.info}</span>
      <div class="flex-grow-1 min-w-0">
        <div class="fw-semibold" style="font-size: 0.875rem;">${escHtml(title)}</div>
        <div class="text-secondary-token" style="font-size: 0.8rem;">${escHtml(message)}</div>
      </div>
    `;
    container.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 260);
    }, 3600);
  };

  const THAI_MONTHS = [
    'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
  ];

  const thaiMonth = (ym) => {
    if (!ym || !String(ym).includes('-')) return ym || '-';
    const [y, m] = String(ym).split('-');
    const idx = parseInt(m, 10) - 1;
    if (idx < 0 || idx > 11 || isNaN(parseInt(y, 10))) return ym;
    return `${THAI_MONTHS[idx]} ${parseInt(y, 10) + 543}`;
  };

  const formatThaiDate = (dateString) => {
    if (!dateString) return '-';
    const date = new Date(dateString + 'T00:00:00');
    if (isNaN(date.getTime())) return dateString;
    return `${date.getDate()} ${THAI_MONTHS[date.getMonth()]} ${date.getFullYear() + 543}`;
  };

  const sha256 = async (str) => {
    const bytes = new TextEncoder().encode(str);
    if (global.crypto && global.crypto.subtle) {
      const buf = await global.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const rrot = (x, n) => (x >>> n) | (x << (32 - n));
    const len = bytes.length;
    const padLen = ((len + 9 + 63) >> 6) << 6;
    const msg = new Uint8Array(padLen);
    msg.set(bytes);
    msg[len] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(padLen - 8, Math.floor((len * 8) / 0x100000000), false);
    dv.setUint32(padLen - 4, (len * 8) >>> 0, false);
    const W = new Uint32Array(64);
    for (let i = 0; i < padLen; i += 64) {
      for (let t = 0; t < 16; t++) W[t] = dv.getUint32(i + t * 4, false);
      for (let t = 16; t < 64; t++) {
        const s0 = rrot(W[t - 15], 7) ^ rrot(W[t - 15], 18) ^ (W[t - 15] >>> 3);
        const s1 = rrot(W[t - 2], 17) ^ rrot(W[t - 2], 19) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let t = 0; t < 64; t++) {
        const S1 = rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
        const S0 = rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      [a, b, c, d, e, f, g, h].forEach((v, idx) => { H[idx] = (H[idx] + v) >>> 0; });
    }
    return H.map((v) => v.toString(16).padStart(8, '0')).join('');
  };

  const copyToClipboard = async (text) => {
    if (navigator.clipboard && global.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('ไม่สามารถคัดลอกข้อความในสภาพแวดล้อมนี้ได้');
    return true;
  };

  let _html2canvasPromise = null;
  const loadHtml2Canvas = () => {
    if (typeof global.html2canvas === 'function') return Promise.resolve(global.html2canvas);
    if (_html2canvasPromise) return _html2canvasPromise;
    _html2canvasPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
      s.crossOrigin = 'anonymous';
      s.onload = () => (typeof global.html2canvas === 'function' ? resolve(global.html2canvas) : reject(new Error('โหลดตัวสร้างภาพไม่สำเร็จ')));
      s.onerror = () => {
        _html2canvasPromise = null;
        reject(new Error('ไม่สามารถโหลดไลบรารีสร้างรูปภาพได้ กรุณาตรวจสอบอินเทอร์เน็ต'));
      };
      document.head.appendChild(s);
    });
    return _html2canvasPromise;
  };

  const compressFileToDataUrl = (file) =>
    new Promise((resolve, reject) => {
      if (!file) return resolve('');
      const isImage = file.type.startsWith('image/');
      const isPdf = file.type === 'application/pdf';
      if (!isImage && !isPdf) {
        return reject(new Error('รองรับเฉพาะไฟล์รูปภาพ (JPG/PNG/WebP) หรือ PDF เท่านั้น'));
      }
      if (isPdf) {
        if (file.size > 250 * 1024) {
          return reject(new Error('ไฟล์ PDF ต้องมีขนาดไม่เกิน 250 KB'));
        }
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = () => reject(new Error('อ่านไฟล์ PDF ไม่สำเร็จ'));
        reader.readAsDataURL(file);
        return;
      }
      if (file.size > 8 * 1024 * 1024) {
        return reject(new Error('ไฟล์รูปภาพต้องมีขนาดไม่เกิน 8 MB'));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('อ่านไฟล์รูปภาพไม่สำเร็จ'));
      reader.onload = (e) => {
        const img = new Image();
        img.onerror = () => reject(new Error('ไฟล์รูปภาพเสียหายหรือไม่รองรับ'));
        img.onload = () => {
          const maxDim = 1024;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
          if (dataUrl.length > 340000) {
            resolve(canvas.toDataURL('image/jpeg', 0.52));
          } else {
            resolve(dataUrl);
          }
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });

  const data = {
    buildings: db.load('buildings'),
    rooms: db.load('rooms'),
    customers: db.load('customers'),
    bookings: db.load('bookings'),
    bills: db.load('bills'),
    inquiries: db.load('inquiries'),
    config: Object.assign({}, DEFAULT_CONFIG, db.obj('config'))
  };

  const state = {
    filterStatus: 'available,occupied,booked,maintenance',
    filterRoomUtil: null,
    billStatusFilter: 'all',
    page: { customers: 1, utils: 1, bills: 1 },
    limit: 10,
    userRole: null,
    authMode: null,
    userEmail: '',
    currentView: 'dashboard',
    settingsTab: 'buildings',
    isDarkMode: getStorageItem('theme') === 'dark',
    pendingBookingReturn: false,
    pendingBookingRoomId: '',
    busyCapture: false,
    dirtyMeters: false
  };

  global.core = {
    STORAGE_PREFIX,
    DEFAULT_CONFIG,
    toDocId,
    escHtml,
    escJs,
    safeJsonParse,
    getStorageItem,
    setStorageItem,
    removeStorageItem,
    db,
    data,
    state,
    soundFX,
    haptic,
    uiDialog,
    toast,
    thaiMonth,
    formatThaiDate,
    sha256,
    copyToClipboard,
    loadHtml2Canvas,
    compressFileToDataUrl
  };
})(window);

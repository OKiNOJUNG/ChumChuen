/* ==========================================================================
   CHUMCHUEN HOMEY — APPLICATION CONTROLLER (OPERATOR + TENANT PORTAL)
   ========================================================================== */
(function (global) {
  'use strict';

  const {
    DEFAULT_CONFIG,
    escHtml,
    escJs,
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
  } = global.core;

  const VIEW_META = {
    dashboard: ['แดชบอร์ด', 'ภาพรวมสถานะห้องพักและการเงิน'],
    buildings: ['อาคารและห้องพัก', 'จัดการสถานะและตรวจสอบข้อมูลห้อง'],
    customers: ['ข้อมูลผู้เช่า', 'รายชื่อ ประวัติ และเอกสารผู้เช่า'],
    utilities: ['จดมิเตอร์น้ำ-ไฟ', 'บันทึกเลขมิเตอร์และคำนวณยอดอัตโนมัติ'],
    billing: ['จัดการรอบบิล', 'รายการใบแจ้งหนี้และการรับชำระเงิน'],
    settings: ['ตั้งค่าระบบ', 'กำหนดอาคาร อัตราค่าบริการ บัญชี และคลาวด์']
  };

  let currentLoginMode = 'cloud';
  let currentCustomerDocData = '';
  let lastTriggerEl = null;

  const setFieldError = (fieldId, message) => {
    const input = document.getElementById(fieldId);
    const err = document.getElementById(fieldId + '-error') || document.getElementById(fieldId + 'Error');
    if (input) input.classList.toggle('is-invalid', Boolean(message));
    if (err) {
      err.textContent = message || '';
      err.classList.toggle('d-none', !message);
    }
  };

  const getBankForRoom = (roomId) => {
    const rule = (data.config.secondaryRule || '').trim();
    const useSecondary = Boolean(rule && String(roomId || '').includes(rule) && (data.config.bankName2 || data.config.accNo2));
    if (useSecondary) {
      return {
        bankName: data.config.bankName2 || 'ยังไม่ระบุธนาคาร',
        accName: data.config.accName2 || 'ยังไม่ระบุชื่อบัญชี',
        accNo: data.config.accNo2 || 'ยังไม่ระบุเลขบัญชี',
        lineId: data.config.lineId2 || '-'
      };
    }
    return {
      bankName: data.config.bankName || 'ยังไม่ระบุธนาคาร',
      accName: data.config.accName || 'ยังไม่ระบุชื่อบัญชี',
      accNo: data.config.accNo || 'ยังไม่ระบุเลขบัญชี',
      lineId: data.config.lineId || '-'
    };
  };

  const diffDays = (inStr, outStr) => {
    if (!inStr || !outStr) return 0;
    const d1 = new Date(inStr + 'T00:00:00');
    const d2 = new Date(outStr + 'T00:00:00');
    if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return 0;
    return Math.round((d2.getTime() - d1.getTime()) / 86400000);
  };

  const addDaysIso = (isoDate, days) => {
    const d = new Date((isoDate || new Date().toISOString().slice(0, 10)) + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  };

  const app = {
    init: async () => {
      app.applyTheme(state.isDarkMode, false);
      app.updateSoundButton();

      const today = new Date().toISOString().slice(0, 10);
      const currentMonth = today.slice(0, 7);
      const meterMonthEl = document.getElementById('meterMonth');
      const billFilterEl = document.getElementById('bill-month-filter');
      if (meterMonthEl) meterMonthEl.value = currentMonth;
      if (billFilterEl) billFilterEl.value = currentMonth;

      const tIn = document.getElementById('tenantCalcIn');
      const tOut = document.getElementById('tenantCalcOut');
      if (tIn) tIn.value = today;
      if (tOut) tOut.value = addDaysIso(today, 2);

      // Modal focus management & Esc key sidebar close
      document.querySelectorAll('.modal').forEach((modalEl) => {
        modalEl.addEventListener('show.bs.modal', () => {
          lastTriggerEl = document.activeElement;
        });
        modalEl.addEventListener('shown.bs.modal', () => {
          const focusable = modalEl.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button.btn-primary');
          if (focusable) focusable.focus();
        });
        modalEl.addEventListener('hidden.bs.modal', () => {
          if (lastTriggerEl && typeof lastTriggerEl.focus === 'function' && document.contains(lastTriggerEl)) {
            lastTriggerEl.focus();
          }
        });
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          const sidebar = document.getElementById('mainSidebar');
          if (sidebar && sidebar.classList.contains('show')) {
            app.toggleSidebar(false);
          }
        }
      });

      window.addEventListener('hashchange', () => {
        const h = (location.hash || '').replace('#', '').toLowerCase();
        if (!state.userRole) {
          if (h === 'staff' || h === 'admin' || h === 'login') app.showStaffLogin(true);
          else app.showTenantPortal(true);
          return;
        }
        if (VIEW_META[h] && h !== state.currentView) {
          app.nav(h, true);
        }
      });

      app.updateLocalPassHint();
      app.renderTenantPortal();

      // Restore authenticated session cleanly
      const savedMode = getStorageItem('auth_mode');
      const savedRole = getStorageItem('role');
      const loggedIn = getStorageItem('logged_in') === 'true';

      if (loggedIn && savedRole) {
        state.userRole = savedRole;
        state.authMode = savedMode || 'local';
        state.userEmail = getStorageItem('user_email') || '';
        if (state.authMode === 'cloud') {
          const ok = await global.cloud.resumeAuthenticatedSession();
          if (!ok) {
            removeStorageItem('logged_in');
            state.userRole = null;
            app.showStaffLogin(true);
            return;
          }
        } else {
          global.cloud.updateBadge(false, 'บนเครื่องนี้');
        }
        app.showApp();
      } else {
        const h = (location.hash || '').replace('#', '').toLowerCase();
        if (h === 'staff' || h === 'admin' || h === 'login') app.showStaffLogin(true);
        else app.showTenantPortal(true);
      }
    },

    // --- THEME & SOUND ---
    applyTheme: (isDark, showFeedback = true) => {
      state.isDarkMode = Boolean(isDark);
      document.body.classList.toggle('dark-mode', state.isDarkMode);
      document.documentElement.setAttribute('data-bs-theme', state.isDarkMode ? 'dark' : 'light');
      setStorageItem('theme', state.isDarkMode ? 'dark' : 'light');

      const icon = state.isDarkMode
        ? '<i class="fas fa-sun" style="color:#f59e0b;" aria-hidden="true"></i>'
        : '<i class="fas fa-moon" aria-hidden="true"></i>';
      const btnApp = document.getElementById('themeToggleBtn');
      const btnEntry = document.getElementById('entryThemeBtn');
      const btnStaff = document.getElementById('staffThemeBtn');
      if (btnApp) btnApp.innerHTML = icon;
      if (btnEntry) btnEntry.innerHTML = icon;
      if (btnStaff) btnStaff.innerHTML = icon;

      if (showFeedback) {
        toast(state.isDarkMode ? 'เปิดโหมดมืด' : 'เปิดโหมดสว่าง', 'ปรับธีมหน้าจอเรียบร้อยแล้ว', 'info');
        if (state.userRole && state.currentView === 'dashboard') app.renderDashboard();
      }
    },

    toggleTheme: () => app.applyTheme(!state.isDarkMode, true),

    toggleSound: () => {
      soundFX.enabled = !soundFX.enabled;
      setStorageItem('sound', String(soundFX.enabled));
      app.updateSoundButton();
      toast(soundFX.enabled ? 'เปิดเสียงเอฟเฟกต์' : 'ปิดเสียงเอฟเฟกต์', soundFX.enabled ? 'เปิดการแจ้งเตือนด้วยเสียงแล้ว' : 'ปิดเสียงตอบสนองแล้ว', soundFX.enabled ? 'success' : 'info');
    },

    updateSoundButton: () => {
      const btn = document.getElementById('soundToggleBtn');
      if (!btn) return;
      btn.innerHTML = soundFX.enabled
        ? '<i class="fas fa-volume-up text-primary-ink" aria-hidden="true"></i>'
        : '<i class="fas fa-volume-mute text-muted-token" aria-hidden="true"></i>';
      btn.setAttribute('aria-pressed', String(soundFX.enabled));
    },

    clearFieldError: (prefix) => setFieldError(prefix, ''),

    // --- SEPARATED PUBLIC TENANT PORTAL vs DEDICATED STAFF LOGIN ---
    showTenantPortal: (fromHash = false) => {
      document.getElementById('appSection').classList.add('d-none');
      document.getElementById('staffLoginSection').classList.add('d-none');
      document.getElementById('tenantPortalSection').classList.remove('d-none');
      document.title = 'Chumchuen Homey — ที่พักรายวันและรายเดือน';
      if (!fromHash && location.hash && location.hash !== '#tenant') {
        history.replaceState(null, '', location.pathname);
      }
      app.renderTenantPortal();
    },

    showStaffLogin: (fromHash = false) => {
      document.getElementById('appSection').classList.add('d-none');
      document.getElementById('tenantPortalSection').classList.add('d-none');
      document.getElementById('staffLoginSection').classList.remove('d-none');
      document.title = 'เข้าสู่ระบบเจ้าหน้าที่ — Chumchuen Homey';
      if (!fromHash && location.hash !== '#staff') {
        location.hash = 'staff';
      }
      app.updateLocalPassHint();
      app.setLoginMode(global.cloud.hasValidCloudConfig() ? 'cloud' : 'local');
    },

    switchTenantTab: (tab, scrollToSection = false) => {
      const isBooking = tab === 'booking';
      const bTab = document.getElementById('tab-tenant-booking');
      const rTab = document.getElementById('tab-tenant-bill');
      const bPanel = document.getElementById('tenant-view-booking');
      const rPanel = document.getElementById('tenant-view-bill');

      if (bTab) { bTab.classList.toggle('active', isBooking); bTab.setAttribute('aria-selected', String(isBooking)); }
      if (rTab) { rTab.classList.toggle('active', !isBooking); rTab.setAttribute('aria-selected', String(!isBooking)); }
      if (bPanel) bPanel.classList.toggle('d-none', !isBooking);
      if (rPanel) rPanel.classList.toggle('d-none', isBooking);

      if (isBooking) app.renderTenantPortal();
      if (scrollToSection) {
        (isBooking ? bPanel : rPanel)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },

    setLoginMode: (mode) => {
      currentLoginMode = mode === 'cloud' ? 'cloud' : 'local';
      const isCloud = currentLoginMode === 'cloud';
      document.getElementById('auth-mode-local')?.classList.toggle('active', !isCloud);
      document.getElementById('auth-mode-local')?.setAttribute('aria-pressed', String(!isCloud));
      document.getElementById('auth-mode-cloud')?.classList.toggle('active', isCloud);
      document.getElementById('auth-mode-cloud')?.setAttribute('aria-pressed', String(isCloud));
      document.getElementById('login-local-fields')?.classList.toggle('d-none', isCloud);
      document.getElementById('login-cloud-fields')?.classList.toggle('d-none', !isCloud);
      document.getElementById('staffConnConfigBtn')?.classList.toggle('d-none', !isCloud);
      document.getElementById('loginFormError')?.classList.add('d-none');
    },

    updateLocalPassHint: () => {
      const hint = document.getElementById('localPassHint');
      if (!hint) return;
      const hasHash = Boolean(getStorageItem('local_pass_hash'));
      hint.textContent = hasHash
        ? 'กรอกรหัสผ่านที่ตั้งไว้บนอุปกรณ์นี้'
        : 'เข้าใช้งานครั้งแรกบนอุปกรณ์นี้: ตั้งรหัสผ่านอย่างน้อย 4 ตัวอักษร';
    },

    handleLoginSubmit: async (e) => {
      e.preventDefault();
      const formErr = document.getElementById('loginFormError');
      const btn = document.getElementById('loginSubmitBtn');
      formErr.classList.add('d-none');
      formErr.textContent = '';

      if (currentLoginMode === 'local') {
        const passEl = document.getElementById('localPassphrase');
        const roleEl = document.getElementById('localRoleSelect');
        const pass = (passEl.value || '').trim();
        setFieldError('localPass', '');
        if (pass.length < 4) {
          setFieldError('localPass', 'กรุณากรอกรหัสผ่านอย่างน้อย 4 ตัวอักษร');
          passEl.focus();
          return;
        }
        btn.disabled = true;
        try {
          const hash = await sha256('chumchuen_local::' + pass);
          const stored = getStorageItem('local_pass_hash');
          if (!stored) {
            setStorageItem('local_pass_hash', hash);
          } else if (stored !== hash) {
            formErr.textContent = 'รหัสผ่านใช้งานบนเครื่องไม่ถูกต้อง';
            formErr.classList.remove('d-none');
            passEl.value = '';
            passEl.focus();
            soundFX.warning();
            return;
          }
          const role = roleEl.value === 'user' ? 'user' : 'admin';
          state.userRole = role;
          state.authMode = 'local';
          state.userEmail = '';
          setStorageItem('logged_in', 'true');
          setStorageItem('role', role);
          setStorageItem('auth_mode', 'local');
          removeStorageItem('user_email');
          passEl.value = '';
          global.cloud.updateBadge(false, 'บนเครื่องนี้');
          toast('เข้าสู่ระบบสำเร็จ', role === 'admin' ? 'ผู้ดูแลระบบ' : 'เจ้าหน้าที่', 'success');
          app.showApp();
        } finally {
          btn.disabled = false;
        }
        return;
      }

      // Cloud Email/Password Authentication
      const emailEl = document.getElementById('cloudEmail');
      const passEl = document.getElementById('cloudPassword');
      const email = (emailEl.value || '').trim();
      const pass = passEl.value || '';
      setFieldError('cloudEmail', '');
      setFieldError('cloudPass', '');

      let invalid = false;
      if (!email || !email.includes('@')) {
        setFieldError('cloudEmail', 'กรุณากรอกอีเมลให้ถูกต้อง');
        invalid = true;
      }
      if (!pass) {
        setFieldError('cloudPass', 'กรุณากรอกรหัสผ่าน');
        invalid = true;
      }
      if (invalid) return;

      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> กำลังเข้าสู่ระบบ...';
      try {
        const res = await global.cloud.signInWithEmail(email, pass);
        if (!res.ok) {
          formErr.textContent = res.error;
          formErr.classList.remove('d-none');
          soundFX.warning();
          return;
        }
        state.userRole = res.role;
        state.authMode = 'cloud';
        state.userEmail = res.email;
        setStorageItem('logged_in', 'true');
        setStorageItem('role', res.role);
        setStorageItem('auth_mode', 'cloud');
        setStorageItem('user_email', res.email);
        passEl.value = '';
        toast('เข้าสู่ระบบสำเร็จ', `ยินดีต้อนรับ ${res.email}`, 'success');
        app.showApp();
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<span>เข้าสู่ระบบ</span><i class="fas fa-arrow-right" aria-hidden="true"></i>';
      }
    },

    resetLocalPassphrase: async () => {
      const ok = await uiDialog.confirm(
        'รีเซ็ตรหัสผ่านออฟไลน์?',
        'ครั้งถัดไปที่เข้าสู่ระบบโหมดออฟไลน์บนเครื่องนี้ คุณสามารถตั้งรหัสผ่านใหม่ได้ทันที',
        'รีเซ็ตรหัสผ่าน',
        'warning',
        false
      );
      if (!ok) return;
      removeStorageItem('local_pass_hash');
      toast('รีเซ็ตสำเร็จ', 'ตั้งรหัสผ่านใหม่ได้ในการเข้าสู่ระบบครั้งถัดไป', 'success');
    },

    // --- TENANT SELF-SERVICE PORTAL ---
    renderTenantPortal: () => {
      const available = data.rooms.filter((r) => r.status === 'available')
        .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' }));
      const badge = document.getElementById('tenant-vacant-badge');
      if (badge) badge.textContent = `ว่าง ${available.length} ห้อง`;

      const listEl = document.getElementById('tenantAvailableRoomsList');
      const selEl = document.getElementById('inqRoom');
      if (selEl) {
        selEl.innerHTML = '<option value="">ไม่ระบุ / ให้ผู้ดูแลแนะนำ</option>' +
          available.map((r) => `<option value="${escHtml(r.id)}">ห้อง ${escHtml(r.id)} (อาคาร ${escHtml(r.building)} ชั้น ${escHtml(r.floor)})</option>`).join('');
      }
      if (listEl) {
        if (available.length === 0) {
          listEl.innerHTML = `
            <div class="empty-state" style="grid-column: 1 / -1;">
              <div class="empty-state-icon"><i class="fas fa-door-closed" aria-hidden="true"></i></div>
              <div class="fw-semibold mb-1">ขณะนี้ยังไม่มีห้องว่างแสดงบนเครื่องนี้</div>
              <div class="small text-muted-token">คุณยังสามารถกรอกแบบฟอร์มด้านล่างเพื่อฝากชื่อและเบอร์ติดต่อรอห้องว่างได้</div>
            </div>`;
        } else {
          listEl.innerHTML = available.map((r) => `
            <button type="button" class="room-tile" onclick="app.selectTenantRoom('${escJs(r.id)}')">
              <div class="d-flex justify-content-between align-items-center w-100">
                <span class="status-badge status-available"><span class="status-dot" aria-hidden="true"></span>ว่าง</span>
                <span class="text-muted-token small">ชั้น ${escHtml(r.floor)}</span>
              </div>
              <div class="room-tile-id">${escHtml(r.id)}</div>
              <div class="room-tile-tenant num">รายเดือน ${Number(data.config.monthlyRent || 0).toLocaleString()} บ. | รายวัน ${Number(data.config.dailyRate || 0).toLocaleString()} บ.</div>
            </button>
          `).join('');
        }
      }
      app.updateTenantCalculator();
    },

    selectTenantRoom: (roomId) => {
      const sel = document.getElementById('inqRoom');
      if (sel) sel.value = roomId;
      const nameInput = document.getElementById('inqName');
      if (nameInput) nameInput.focus();
      toast('เลือกห้องที่สนใจแล้ว', `ห้อง ${roomId} ถูกเลือกในแบบฟอร์มขอจอง`, 'info');
    },

    updateTenantCalculator: () => {
      const type = document.getElementById('tenantCalcType')?.value || 'monthly';
      const outWrap = document.getElementById('tenantCalcOutWrap');
      const detailEl = document.getElementById('tenantCalcDetail');
      const estEl = document.getElementById('tenantCalcEstimate');
      if (!detailEl || !estEl) return;

      const monthly = Number(data.config.monthlyRent || 0);
      const daily = Number(data.config.dailyRate || 0);
      const deposit = Number(data.config.deposit || 0);

      if (type === 'daily') {
        outWrap?.classList.remove('d-none');
        const inDate = document.getElementById('tenantCalcIn')?.value;
        const outDate = document.getElementById('tenantCalcOut')?.value;
        const nights = Math.max(1, diffDays(inDate, outDate));
        const total = nights * daily + deposit;
        detailEl.textContent = `พักระยะสั้น ${nights} คืน × ${daily.toLocaleString()} บ. + ประกัน ${deposit.toLocaleString()} บ.`;
        estEl.textContent = `${total.toLocaleString()} บาท`;
      } else {
        outWrap?.classList.add('d-none');
        const total = monthly + deposit;
        detailEl.textContent = `พักรายเดือน ${monthly.toLocaleString()} บ. + ประกัน ${deposit.toLocaleString()} บ. (ไฟ ${data.config.elecRate || 0} บ. / น้ำ ${data.config.waterRate || 0} บ.)`;
        estEl.textContent = `${total.toLocaleString()} บาท`;
      }
    },

    submitTenantInquiry: (e) => {
      e.preventDefault();
      const nameEl = document.getElementById('inqName');
      const phoneEl = document.getElementById('inqPhone');
      const roomEl = document.getElementById('inqRoom');
      const noteEl = document.getElementById('inqNote');
      const name = (nameEl.value || '').trim();
      const phone = (phoneEl.value || '').replace(/[^0-9]/g, '');

      setFieldError('inqName', '');
      setFieldError('inqPhone', '');
      let bad = false;
      if (!name) { setFieldError('inqName', 'กรุณากรอกชื่อ-นามสกุลผู้ติดต่อ'); bad = true; }
      if (phone.length < 9 || phone.length > 10) { setFieldError('inqPhone', 'กรุณากรอกเบอร์โทรศัพท์ 9–10 หลัก'); bad = true; }
      if (bad) return;

      const stayType = document.getElementById('tenantCalcType')?.value || 'monthly';
      const inDate = document.getElementById('tenantCalcIn')?.value || new Date().toISOString().slice(0, 10);
      const outDate = stayType === 'daily' ? (document.getElementById('tenantCalcOut')?.value || '') : '';

      data.inquiries.unshift({
        id: Date.now(),
        name,
        phone,
        roomId: roomEl.value || '',
        stayType,
        checkInDate: inDate,
        checkOutDate: outDate,
        note: (noteEl.value || '').trim(),
        createdAt: new Date().toISOString()
      });
      db.save('inquiries', data.inquiries);
      e.target.reset();
      toast('ส่งคำขอจองเรียบร้อย', 'เจ้าหน้าที่ได้รับข้อมูลคำขอของคุณแล้ว', 'success');
    },

    lookupTenantBill: (e) => {
      e.preventDefault();
      const roomInput = (document.getElementById('lookupRoomId').value || '').trim();
      const last4 = (document.getElementById('lookupPhoneLast4').value || '').replace(/[^0-9]/g, '');
      const errEl = document.getElementById('lookupError');
      const resEl = document.getElementById('tenantBillLookupResult');
      errEl.classList.add('d-none');

      if (!roomInput || last4.length !== 4) {
        errEl.textContent = 'กรุณากรอกเลขห้องพัก และเบอร์โทรศัพท์ 4 หลักท้ายให้ครบถ้วน';
        errEl.classList.remove('d-none');
        return;
      }

      const booking = data.bookings.find(
        (b) => b.roomId.toLowerCase() === roomInput.toLowerCase() && (b.status === 'active' || b.status === 'booked')
      );
      const customer = booking ? data.customers.find((c) => String(c.id) === String(booking.customerId)) : null;
      const custDigits = customer ? String(customer.phone || '').replace(/[^0-9]/g, '') : '';

      if (!booking || !customer || !custDigits.endsWith(last4)) {
        resEl.innerHTML = `
          <div class="callout callout-warning">
            <i class="fas fa-exclamation-circle mt-1" aria-hidden="true"></i>
            <div>ไม่พบข้อมูลห้องพักที่ตรงกับเลขห้องและเบอร์โทร 4 หลักท้ายที่ระบุ</div>
          </div>`;
        return;
      }

      const roomBills = data.bills
        .filter((b) => b.roomId === booking.roomId)
        .sort((a, b) => String(b.month).localeCompare(String(a.month)));

      if (roomBills.length === 0) {
        resEl.innerHTML = `
          <div class="callout callout-info">
            <i class="fas fa-info-circle mt-1" aria-hidden="true"></i>
            <div>พบสัญญาห้อง <strong>${escHtml(booking.roomId)}</strong> แต่ยังไม่มีรายการใบแจ้งหนี้ในระบบ</div>
          </div>`;
        return;
      }

      const latest = roomBills[0];
      const bank = getBankForRoom(latest.roomId);
      const paidBadge = latest.status === 'paid'
        ? '<span class="status-badge status-paid">ชำระแล้ว</span>'
        : '<span class="status-badge status-unpaid">รอชำระ</span>';

      resEl.innerHTML = `
        <div class="surface-inset p-3">
          <div class="d-flex justify-content-between align-items-center mb-2">
            <strong>ห้อง ${escHtml(latest.roomId)} — ${escHtml(thaiMonth(latest.month))}</strong>
            ${paidBadge}
          </div>
          <div class="small d-flex justify-content-between py-1"><span>ค่าเช่าห้อง</span><span class="num">${Number(latest.rent || 0).toLocaleString()} บาท</span></div>
          <div class="small d-flex justify-content-between py-1"><span>ค่าไฟ (${latest.elec ? latest.elec.units : 0} หน่วย)</span><span class="num">${Number(latest.elec ? latest.elec.total : 0).toLocaleString()} บาท</span></div>
          <div class="small d-flex justify-content-between py-1"><span>ค่าน้ำ (${latest.water ? latest.water.units : 0} หน่วย)</span><span class="num">${Number(latest.water ? latest.water.total : 0).toLocaleString()} บาท</span></div>
          <div class="d-flex justify-content-between pt-2 mt-1 border-top" style="border-color: var(--border-subtle) !important;">
            <strong>ยอดสุทธิ</strong>
            <strong class="num text-primary-ink">${Number(latest.total || 0).toLocaleString()} บาท</strong>
          </div>
          ${bank.accNo !== 'ยังไม่ระบุเลขบัญชี' ? `
            <div class="small text-secondary-token mt-3 pt-2 border-top" style="border-color: var(--border-subtle) !important;">
              <div><strong>ช่องทางโอน:</strong> ${escHtml(bank.bankName)}</div>
              <div class="num">เลขบัญชี: ${escHtml(bank.accNo)} (${escHtml(bank.accName)})</div>
              <div>Line แจ้งสลิป: ${escHtml(bank.lineId)}</div>
            </div>` : ''}
        </div>`;
    },

    // --- AUTHENTICATED SHELL & ROUTING ---
    showApp: () => {
      document.getElementById('tenantPortalSection').classList.add('d-none');
      document.getElementById('staffLoginSection').classList.add('d-none');
      document.getElementById('appSection').classList.remove('d-none');

      const isAdmin = state.userRole === 'admin';
      const displayLabel = state.userEmail || (isAdmin ? 'Admin' : 'Staff');
      document.getElementById('userDisplay').textContent = displayLabel;

      document.querySelectorAll('.menu-settings, .menu-settings-btn').forEach((el) => {
        el.classList.toggle('d-none', !isAdmin);
      });
      const cloudBtn = document.getElementById('cloudStatusBtn');
      if (cloudBtn) cloudBtn.classList.toggle('d-none', !isAdmin);

      const initialHash = (location.hash || '#dashboard').replace('#', '');
      const startView = VIEW_META[initialHash] && (isAdmin || initialHash !== 'settings') ? initialHash : 'dashboard';
      app.nav(startView, true);
    },

    logout: async () => {
      const confirmed = await uiDialog.confirm('ออกจากระบบ?', 'คุณต้องการออกจากระบบจัดการหอพักหรือไม่?', 'ออกจากระบบ', 'warning', true);
      if (!confirmed) return;
      await global.cloud.signOutCloud();
      removeStorageItem('logged_in');
      removeStorageItem('role');
      removeStorageItem('auth_mode');
      removeStorageItem('user_email');
      state.userRole = null;
      state.authMode = null;
      state.userEmail = '';
      app.toggleSidebar(false);
      history.replaceState(null, '', location.pathname);
      app.showTenantPortal(true);
      toast('ออกจากระบบแล้ว', 'กลับมาที่หน้าหลักเรียบร้อย', 'info');
    },

    toggleSidebar: (force) => {
      const sidebar = document.getElementById('mainSidebar');
      const backdrop = document.getElementById('sidebarBackdrop');
      const btn = document.getElementById('mobileMenuBtn');
      if (!sidebar) return;
      const open = typeof force === 'boolean' ? force : !sidebar.classList.contains('show');
      sidebar.classList.toggle('show', open);
      if (backdrop) backdrop.classList.toggle('show', open);
      if (btn) btn.setAttribute('aria-expanded', String(open));
    },

    nav: (view, fromHash = false) => {
      if (view === 'settings' && state.userRole !== 'admin') {
        return uiDialog.alert('ไม่มีสิทธิ์เข้าถึง', 'เมนูตั้งค่าระบบเฉพาะผู้ดูแลระบบเท่านั้น', 'warning');
      }
      if (!VIEW_META[view]) view = 'dashboard';
      state.currentView = view;

      if (!fromHash && location.hash !== '#' + view) {
        location.hash = view;
      }

      document.querySelectorAll('.view-section').forEach((el) => el.classList.add('d-none'));
      const targetView = document.getElementById('view-' + view);
      if (targetView) targetView.classList.remove('d-none');

      document.querySelectorAll('.sidebar-link').forEach((btn) => {
        const active = btn.getAttribute('data-view') === view;
        btn.classList.toggle('active', active);
        if (active) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });

      document.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
        const active = btn.id === 'mob-nav-' + view;
        btn.classList.toggle('active', active);
        if (active) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });

      const [title, subtitle] = VIEW_META[view];
      document.getElementById('pageTitle').textContent = title;
      document.getElementById('pageSubtitle').textContent = subtitle;
      document.title = `${title} — Chumchuen Homey`;

      app.toggleSidebar(false);
      app.renderCurrentView();
    },

    renderCurrentView: () => {
      const view = state.currentView || 'dashboard';
      if (view === 'dashboard') app.renderDashboard();
      else if (view === 'buildings') app.renderBuildings();
      else if (view === 'customers') app.renderCustomers();
      else if (view === 'utilities') app.renderUtilities();
      else if (view === 'billing') app.renderBillingTable();
      else if (view === 'settings') app.renderSettings();
    },

    navFilteredRooms: (status) => {
      state.filterStatus = status === 'all' ? 'available,occupied,booked,maintenance' : status;
      app.syncStatusChipAria();
      app.nav('buildings');
    },

    navFilteredBills: (status) => {
      const sel = document.getElementById('bill-status-filter');
      if (sel) sel.value = status;
      const m = document.getElementById('bill-month-filter');
      if (m) m.value = '';
      app.nav('billing');
    },

    openMobileQuickActionModal: () => {
      const el = document.getElementById('mobileQuickActionModal');
      if (el && global.bootstrap) global.bootstrap.Modal.getOrCreateInstance(el).show();
    },

    runQuickAction: (fn) => {
      const el = document.getElementById('mobileQuickActionModal');
      if (!el || !global.bootstrap) return fn();
      const inst = global.bootstrap.Modal.getInstance(el);
      if (inst && el.classList.contains('show')) {
        el.addEventListener('hidden.bs.modal', () => fn(), { once: true });
        inst.hide();
      } else {
        fn();
      }
    },

    paginate: (items, page) => items.slice((page - 1) * state.limit, page * state.limit),

    renderPager: (total, page, containerId, fnName) => {
      const pages = Math.ceil(total / state.limit);
      const container = document.getElementById(containerId);
      if (!container) return;
      if (pages <= 1) { container.innerHTML = ''; return; }
      container.innerHTML = `
        <div class="d-inline-flex align-items-center gap-2">
          <button type="button" class="btn btn-surface btn-sm" ${page === 1 ? 'disabled' : ''} onclick="app.changePage('${fnName}', ${page - 1})">
            <i class="fas fa-chevron-left" aria-hidden="true"></i> ก่อนหน้า
          </button>
          <span class="small text-secondary-token num px-2">หน้า ${page} / ${pages}</span>
          <button type="button" class="btn btn-surface btn-sm" ${page === pages ? 'disabled' : ''} onclick="app.changePage('${fnName}', ${page + 1})">
            ถัดไป <i class="fas fa-chevron-right" aria-hidden="true"></i>
          </button>
        </div>`;
    },

    changePage: async (fn, p) => {
      if (fn === 'renderUtilities' && state.dirtyMeters) {
        const ok = await uiDialog.confirm(
          'มีเลขมิเตอร์ที่ยังไม่บันทึก',
          'หากเปลี่ยนหน้าตอนนี้ ตัวเลขที่เพิ่งกรอกในหน้าปัจจุบันจะหายไป ต้องการเปลี่ยนหน้าหรือไม่?',
          'เปลี่ยนหน้าโดยไม่บันทึก',
          'warning',
          true
        );
        if (!ok) return;
        state.dirtyMeters = false;
      }
      if (fn === 'renderCustomers') state.page.customers = p;
      if (fn === 'renderUtilities') state.page.utils = p;
      if (fn === 'renderBillingTable') state.page.bills = p;
      app[fn]();
    },

    // --- DASHBOARD ---
    renderDashboard: () => {
      const total = data.rooms.length;
      const vacant = data.rooms.filter((r) => r.status === 'available').length;
      const occupied = data.rooms.filter((r) => r.status === 'occupied').length;
      const booked = data.rooms.filter((r) => r.status === 'booked').length;
      const maintenance = data.rooms.filter((r) => r.status === 'maintenance').length;

      const unpaidBills = data.bills.filter((b) => b.status === 'unpaid');
      const paidBills = data.bills.filter((b) => b.status === 'paid');
      const unpaidAmount = unpaidBills.reduce((s, b) => s + Number(b.total || 0), 0);
      const totalRevenue = paidBills.reduce((s, b) => s + Number(b.total || 0), 0);
      const occRate = total > 0 ? Math.round((occupied / total) * 100) : 0;

      document.getElementById('dash-total').textContent = String(total);
      document.getElementById('dash-vacant').textContent = String(vacant);
      document.getElementById('dash-occupied').textContent = String(occupied);
      document.getElementById('dash-unpaid').textContent = String(unpaidBills.length);
      document.getElementById('dash-building-count').textContent = `${data.buildings.length} อาคาร`;
      document.getElementById('dash-booked-count').textContent = `จองไว้ ${booked} ห้อง`;
      document.getElementById('dash-unpaid-amount').textContent = `รวม ${unpaidAmount.toLocaleString()} บาท`;
      document.getElementById('dash-revenue-badge').textContent = `รายรับที่ชำระแล้ว ${totalRevenue.toLocaleString()} บาท`;
      document.getElementById('dash-occupancy-rate').textContent = `อัตราเข้าพัก ${occRate}%`;

      const onboarding = document.getElementById('dash-onboarding');
      if (onboarding) onboarding.classList.toggle('d-none', total > 0 || state.userRole !== 'admin');

      // Pending inquiries
      const inqWrap = document.getElementById('dash-inquiries-wrap');
      const inqList = document.getElementById('dash-inquiries-list');
      const inqCount = document.getElementById('dash-inquiries-count');
      if (inqWrap && inqList && inqCount) {
        if (data.inquiries.length === 0) {
          inqWrap.classList.add('d-none');
        } else {
          inqWrap.classList.remove('d-none');
          inqCount.textContent = `${data.inquiries.length} รายการ`;
          inqList.innerHTML = data.inquiries.slice(0, 5).map((q) => `
            <div class="surface-inset p-3 d-flex justify-content-between align-items-center flex-wrap gap-2">
              <div class="small">
                <strong>${escHtml(q.name)}</strong> (${escHtml(q.phone)}) —
                ${q.stayType === 'daily' ? 'รายวัน' : 'รายเดือน'}
                ${q.roomId ? `ห้อง ${escHtml(q.roomId)}` : 'ไม่ระบุห้อง'}
                ${q.checkInDate ? `| เข้าพัก ${escHtml(formatThaiDate(q.checkInDate))}` : ''}
                ${q.note ? `<div class="text-muted-token">${escHtml(q.note)}</div>` : ''}
              </div>
              <div class="d-flex gap-2">
                <button type="button" class="btn btn-primary btn-sm" onclick="app.acceptInquiry(${q.id})">นำเข้าผู้เช่า/จอง</button>
                <button type="button" class="btn btn-surface btn-sm" onclick="app.dismissInquiry(${q.id})">ปิดรายการ</button>
              </div>
            </div>
          `).join('');
        }
      }

      app.renderDashboardCharts({ vacant, occupied, booked, maintenance, totalRevenue, unpaidAmount, paidBills });
    },

    acceptInquiry: (inqId) => {
      const q = data.inquiries.find((x) => x.id === inqId);
      if (!q) return;
      let existingCust = data.customers.find((c) => c.phone === q.phone);
      if (!existingCust) {
        existingCust = { id: Date.now(), name: q.name, phone: q.phone, idcard: '', document: '' };
        data.customers.push(existingCust);
        db.save('customers', data.customers);
      }
      data.inquiries = data.inquiries.filter((x) => x.id !== inqId);
      db.save('inquiries', data.inquiries);
      app.renderDashboard();
      const targetRoom = q.roomId && data.rooms.some((r) => r.id === q.roomId) ? q.roomId : '';
      app.openBookingForm(targetRoom, null, existingCust.id, q.stayType, q.checkInDate, q.checkOutDate);
    },

    dismissInquiry: (inqId) => {
      data.inquiries = data.inquiries.filter((x) => x.id !== inqId);
      db.save('inquiries', data.inquiries);
      app.renderDashboard();
    },

    renderDashboardCharts: ({ vacant, occupied, booked, maintenance, totalRevenue, unpaidAmount, paidBills }) => {
      const toggleEmpty = (id, isEmpty) => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('d-none', !isEmpty);
      };

      const hasRooms = vacant + occupied + booked + maintenance > 0;
      const hasBills = data.bills.length > 0;
      toggleEmpty('occupancyChartEmpty', !hasRooms);
      toggleEmpty('profitChartEmpty', !hasBills);
      toggleEmpty('utilityChartEmpty', !hasBills);
      toggleEmpty('revenueBreakdownChartEmpty', !hasBills);

      if (typeof global.Chart === 'undefined') return;

      const textColor = state.isDarkMode ? '#cbd5e1' : '#475569';
      const gridColor = state.isDarkMode ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.06)';
      const borderColor = state.isDarkMode ? '#111827' : '#ffffff';

      if (global.occChart) global.occChart.destroy();
      const ctxOcc = document.getElementById('occupancyChart')?.getContext('2d');
      if (ctxOcc && hasRooms) {
        global.occChart = new global.Chart(ctxOcc, {
          type: 'doughnut',
          data: {
            labels: ['ว่าง', 'มีผู้เช่า', 'จองแล้ว', 'ปรับปรุง'],
            datasets: [{
              data: [vacant, occupied, booked, maintenance],
              backgroundColor: ['#047857', '#1d4ed8', '#f59e0b', '#475569'],
              borderWidth: 2,
              borderColor
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '70%',
            plugins: { legend: { position: 'bottom', labels: { color: textColor, font: { family: 'Prompt' } } } }
          }
        });
      }

      if (global.dashChart) global.dashChart.destroy();
      const ctxProf = document.getElementById('profitChart')?.getContext('2d');
      if (ctxProf && hasBills) {
        global.dashChart = new global.Chart(ctxProf, {
          type: 'bar',
          data: {
            labels: ['รายรับที่ชำระแล้ว', 'ยอดค้างชำระ'],
            datasets: [{
              label: 'จำนวนเงิน (บาท)',
              data: [totalRevenue, unpaidAmount],
              backgroundColor: ['#1d4ed8', '#dc2626'],
              borderRadius: 8,
              barThickness: 42
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              y: { grid: { color: gridColor }, ticks: { color: textColor } },
              x: { grid: { display: false }, ticks: { color: textColor } }
            }
          }
        });
      }

      if (global.utilChart) global.utilChart.destroy();
      const ctxUtil = document.getElementById('utilityChart')?.getContext('2d');
      if (ctxUtil && hasBills) {
        const months = Array.from(new Set(data.bills.map((b) => b.month))).sort().slice(-6);
        const elecUnits = months.map((m) => data.bills.filter((b) => b.month === m).reduce((a, b) => a + (b.elec ? Number(b.elec.units || 0) : 0), 0));
        const waterUnits = months.map((m) => data.bills.filter((b) => b.month === m).reduce((a, b) => a + (b.water ? Number(b.water.units || 0) : 0), 0));
        global.utilChart = new global.Chart(ctxUtil, {
          type: 'bar',
          data: {
            labels: months.map(thaiMonth),
            datasets: [
              { label: 'ไฟฟ้า (หน่วย)', data: elecUnits, backgroundColor: '#f59e0b', borderRadius: 6 },
              { label: 'น้ำประปา (หน่วย)', data: waterUnits, backgroundColor: '#0369a1', borderRadius: 6 }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'top', labels: { color: textColor, font: { family: 'Prompt' } } } },
            scales: {
              y: { grid: { color: gridColor }, ticks: { color: textColor } },
              x: { grid: { display: false }, ticks: { color: textColor } }
            }
          }
        });
      }

      if (global.revChart) global.revChart.destroy();
      const ctxRev = document.getElementById('revenueBreakdownChart')?.getContext('2d');
      if (ctxRev && hasBills) {
        const targetBills = paidBills.length > 0 ? paidBills : data.bills;
        const rentSum = targetBills.reduce((a, b) => a + Number(b.rent || 0), 0);
        const elecSum = targetBills.reduce((a, b) => a + (b.elec ? Number(b.elec.total || 0) : 0), 0);
        const waterSum = targetBills.reduce((a, b) => a + (b.water ? Number(b.water.total || 0) : 0), 0);
        const otherSum = targetBills.reduce((a, b) => a + Number(b.otherCost || 0), 0);
        global.revChart = new global.Chart(ctxRev, {
          type: 'doughnut',
          data: {
            labels: ['ค่าเช่าห้อง', 'ค่าไฟฟ้า', 'ค่าน้ำประปา', 'อื่นๆ'],
            datasets: [{
              data: [rentSum, elecSum, waterSum, otherSum],
              backgroundColor: ['#1d4ed8', '#f59e0b', '#0369a1', '#475569'],
              borderWidth: 2,
              borderColor
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '65%',
            plugins: {
              legend: { position: 'bottom', labels: { color: textColor, font: { family: 'Prompt' } } },
              tooltip: { callbacks: { label: (item) => ` ${item.label}: ${Number(item.raw || 0).toLocaleString()} บาท` } }
            }
          }
        });
      }
    },

    // --- BUILDINGS & ROOMS ---
    syncStatusChipAria: () => {
      ['available', 'occupied', 'booked', 'maintenance'].forEach((st) => {
        const btn = document.getElementById('badge-' + st);
        if (btn) btn.setAttribute('aria-pressed', String(state.filterStatus.split(',').includes(st)));
      });
    },

    renderBuildings: () => {
      const filter = document.getElementById('buildingFilter');
      const prev = filter.value || 'all';
      filter.innerHTML = '<option value="all">ทุกอาคาร</option>' +
        data.buildings.map((b) => `<option value="${escHtml(b.name)}">อาคาร ${escHtml(b.name)}</option>`).join('');
      const exists = prev === 'all' || data.buildings.some((b) => b.name === prev);
      filter.value = exists ? prev : 'all';
      app.syncStatusChipAria();
      app.renderRooms();
    },

    filterStatus: (s) => {
      const list = state.filterStatus ? state.filterStatus.split(',').filter(Boolean) : [];
      const idx = list.indexOf(s);
      if (idx > -1) list.splice(idx, 1);
      else list.push(s);
      state.filterStatus = list.join(',');
      app.syncStatusChipAria();
      app.renderRooms();
    },

    resetRoomFilters: () => {
      state.filterStatus = 'available,occupied,booked,maintenance';
      const bf = document.getElementById('buildingFilter');
      const rs = document.getElementById('roomSearchInput');
      if (bf) bf.value = 'all';
      if (rs) rs.value = '';
      app.syncStatusChipAria();
      app.renderRooms();
    },

    renderRooms: () => {
      const grid = document.getElementById('roomGrid');
      if (data.rooms.length === 0) {
        grid.innerHTML = `
          <div class="surface-card empty-state">
            <div class="empty-state-icon"><i class="fas fa-building" aria-hidden="true"></i></div>
            <h2 class="h6 fw-bold mb-1">ยังไม่มีอาคารหรือห้องพักในระบบ</h2>
            <p class="small text-muted-token mb-3">เพิ่มอาคารและเลขห้องในหน้าตั้งค่าเพื่อเริ่มบริหารห้องพัก</p>
            ${state.userRole === 'admin' ? '<button type="button" class="btn btn-primary" onclick="app.nav(\'settings\')"><i class="fas fa-plus" aria-hidden="true"></i> ไปเพิ่มอาคารและห้องพัก</button>' : ''}
          </div>`;
        return;
      }

      const buildFilter = document.getElementById('buildingFilter').value || 'all';
      const searchQuery = (document.getElementById('roomSearchInput')?.value || '').toLowerCase().trim();
      const activeFilters = state.filterStatus ? state.filterStatus.split(',').filter(Boolean) : [];
      const buildingsToShow = buildFilter === 'all' ? data.buildings : data.buildings.filter((b) => b.name === buildFilter);

      const statusLabels = { available: 'ว่าง', occupied: 'มีผู้เช่า', booked: 'จองแล้ว', maintenance: 'ปรับปรุง' };
      let html = '';

      buildingsToShow.forEach((b) => {
        let bRooms = data.rooms.filter((r) => r.building === b.name && activeFilters.includes(r.status));
        if (searchQuery) {
          bRooms = bRooms.filter((r) => {
            const bk = data.bookings.find((k) => k.roomId === r.id && (k.status === 'active' || k.status === 'booked'));
            const c = bk ? data.customers.find((x) => String(x.id) === String(bk.customerId)) : null;
            return r.id.toLowerCase().includes(searchQuery) || (c && c.name.toLowerCase().includes(searchQuery));
          });
        }
        if (bRooms.length === 0) return;

        const floors = [...new Set(bRooms.map((r) => r.floor))].sort((a, c) => Number(a) - Number(c));
        const floorHtml = floors.map((f) => {
          const fRooms = bRooms.filter((r) => r.floor === f);
          const tiles = fRooms.map((r) => {
            const bk = data.bookings.find((k) => k.roomId === r.id && (k.status === 'active' || k.status === 'booked'));
            const cust = bk ? data.customers.find((c) => String(c.id) === String(bk.customerId)) : null;
            return `
              <button type="button" class="room-tile" onclick="app.openRoomPopup('${escJs(r.id)}')">
                <div class="d-flex justify-content-between align-items-center w-100">
                  <span class="status-badge status-${escHtml(r.status)}">
                    <span class="status-dot" aria-hidden="true"></span>${statusLabels[r.status] || escHtml(r.status)}
                  </span>
                </div>
                <div class="room-tile-id">${escHtml(r.id)}</div>
                <div class="room-tile-tenant">${cust ? escHtml(cust.name) : 'พร้อมดำเนินการ'}</div>
              </button>`;
          }).join('');

          return `
            <div class="floor-block">
              <div class="small fw-semibold text-secondary-token mb-2">
                <i class="fas fa-layer-group me-1 text-primary-ink" aria-hidden="true"></i>ชั้น ${escHtml(f)}
              </div>
              <div class="room-grid">${tiles}</div>
            </div>`;
        }).join('');

        html += `
          <div class="building-block">
            <div class="d-flex justify-content-between align-items-center mb-3">
              <h2 class="h6 fw-bold mb-0"><i class="fas fa-building me-2 text-primary-ink" aria-hidden="true"></i>อาคาร ${escHtml(b.name)}</h2>
              <span class="status-badge status-maintenance num">${bRooms.length} ห้อง</span>
            </div>
            ${floorHtml}
          </div>`;
      });

      grid.innerHTML = html || `
        <div class="surface-card empty-state">
          <div class="empty-state-icon"><i class="fas fa-filter" aria-hidden="true"></i></div>
          <h2 class="h6 fw-bold mb-1">ไม่พบห้องพักตามเงื่อนไขที่กรอง</h2>
          <p class="small text-muted-token mb-3">ลองเปลี่ยนสถานะที่เลือกหรือล้างคำค้นหา</p>
          <button type="button" class="btn btn-surface" onclick="app.resetRoomFilters()">ล้างตัวกรองทั้งหมด</button>
        </div>`;
    },

    openRoomPopup: (roomId) => {
      const room = data.rooms.find((r) => r.id === roomId);
      if (!room) return;
      const booking = data.bookings.find((b) => b.roomId === roomId && (b.status === 'active' || b.status === 'booked'));
      document.getElementById('roomProfileTitle').textContent = `ข้อมูลห้อง ${roomId}`;

      let content = '';
      if (room.status === 'available') {
        content = `
          <div class="text-center py-2">
            <div class="empty-state-icon status-available mb-3"><i class="fas fa-check-circle" aria-hidden="true"></i></div>
            <h3 class="h5 fw-bold mb-1">ห้องว่างพร้อมเข้าพัก</h3>
            <p class="small text-secondary-token mb-4 num">รายเดือน ${Number(data.config.monthlyRent || 0).toLocaleString()} บาท | รายวัน ${Number(data.config.dailyRate || 0).toLocaleString()} บาท/คืน</p>
            <div class="d-flex flex-column gap-2">
              <button type="button" class="btn btn-primary w-100" onclick="app.openBookingForm('${escJs(roomId)}')">
                <i class="fas fa-calendar-plus" aria-hidden="true"></i> จอง / เช็คอินเข้าพัก
              </button>
              <button type="button" class="btn btn-surface w-100" onclick="app.setMaintenance('${escJs(roomId)}')">
                <i class="fas fa-tools" aria-hidden="true"></i> แจ้งปิดปรับปรุง
              </button>
            </div>
          </div>`;
      } else if (room.status === 'maintenance') {
        content = `
          <div class="text-center py-2">
            <div class="empty-state-icon status-maintenance mb-3"><i class="fas fa-tools" aria-hidden="true"></i></div>
            <h3 class="h5 fw-bold mb-1">ห้องกำลังปิดปรับปรุง</h3>
            <p class="small text-secondary-token mb-4">อยู่ระหว่างซ่อมแซมหรือทำความสะอาด</p>
            <button type="button" class="btn btn-success w-100" onclick="app.setAvailable('${escJs(roomId)}')">
              <i class="fas fa-check" aria-hidden="true"></i> เปิดห้องให้พร้อมใช้งาน
            </button>
          </div>`;
      } else if (booking) {
        const customer = data.customers.find((c) => String(c.id) === String(booking.customerId)) || { name: 'ไม่ระบุชื่อ', phone: '-' };
        const isBooked = room.status === 'booked';
        content = `
          <div class="surface-inset p-3 mb-3 d-flex justify-content-between align-items-center gap-2">
            <div>
              <h3 class="h6 fw-bold mb-1">${escHtml(customer.name)}</h3>
              <div class="small text-secondary-token">${escHtml(customer.phone || '-')}</div>
            </div>
            <span class="status-badge ${isBooked ? 'status-booked' : 'status-occupied'}">${isBooked ? 'จองแล้ว' : 'มีผู้เช่า'}</span>
          </div>
          <div class="surface-inset p-3 mb-4">
            <div class="row g-2 small">
              <div class="col-6"><span class="text-muted-token d-block">ประเภทสัญญา</span><strong>${booking.type === 'daily' ? `รายวัน (${booking.nights || 1} คืน)` : 'รายเดือน'}</strong></div>
              <div class="col-6"><span class="text-muted-token d-block">วันที่เข้าพัก</span><strong class="num">${escHtml(formatThaiDate(booking.checkInDate))}</strong></div>
              <div class="col-6"><span class="text-muted-token d-block">ค่าเช่า</span><strong class="num">${Number(booking.rentPrice || 0).toLocaleString()} บาท</strong></div>
              <div class="col-6"><span class="text-muted-token d-block">เงินประกัน</span><strong class="num">${Number(booking.deposit || 0).toLocaleString()} บาท</strong></div>
              ${booking.checkOutDate ? `<div class="col-12"><span class="text-muted-token d-block">วันที่เช็คเอาท์</span><strong class="num">${escHtml(formatThaiDate(booking.checkOutDate))}</strong></div>` : ''}
            </div>
          </div>
          <div class="row g-2">
            <div class="col-6">
              <button type="button" class="btn btn-surface w-100" onclick="app.openBookingForm('${escJs(roomId)}', ${booking.id})">
                <i class="fas fa-edit" aria-hidden="true"></i> แก้ไขสัญญา
              </button>
            </div>
            <div class="col-6">
              <button type="button" class="btn btn-outline-danger w-100" onclick="app.processMoveOut('${escJs(roomId)}')">
                <i class="fas fa-sign-out-alt" aria-hidden="true"></i> ${isBooked ? 'ยกเลิกจอง' : 'ย้ายออก'}
              </button>
            </div>
            ${!isBooked ? `
              <div class="col-6">
                <button type="button" class="btn btn-warning w-100" onclick="app.goToUtilities('${escJs(roomId)}')">
                  <i class="fas fa-bolt" aria-hidden="true"></i> จดมิเตอร์
                </button>
              </div>
              <div class="col-6">
                <button type="button" class="btn btn-success w-100" onclick="app.showBillHistory('${escJs(roomId)}')">
                  <i class="fas fa-file-invoice" aria-hidden="true"></i> ประวัติบิล
                </button>
              </div>` : ''}
          </div>`;
      }

      document.getElementById('roomProfileContent').innerHTML = content;
      global.bootstrap.Modal.getOrCreateInstance(document.getElementById('roomProfileModal')).show();
    },

    goToUtilities: (roomId) => {
      global.bootstrap.Modal.getInstance(document.getElementById('roomProfileModal'))?.hide();
      state.filterRoomUtil = roomId;
      app.nav('utilities');
    },

    clearUtilFilter: () => {
      state.filterRoomUtil = null;
      app.renderUtilities();
    },

    // --- BOOKING FORM (FIXED DAILY NIGHTS + NO STACKED MODALS) ---
    openBookingModal: () => {
      const availableRooms = data.rooms.filter((r) => r.status === 'available');
      if (data.rooms.length === 0) {
        return uiDialog.alert('ยังไม่มีห้องพัก', 'กรุณาเพิ่มอาคารและห้องพักในหน้าตั้งค่าก่อนทำรายการจอง', 'warning');
      }
      if (availableRooms.length === 0) {
        return uiDialog.alert('ไม่มีห้องว่าง', 'ห้องพักทั้งหมดถูกเข้าพัก จองแล้ว หรือปิดปรับปรุงอยู่', 'info');
      }
      app.openBookingForm(availableRooms[0].id);
    },

    openBookingForm: (roomId, bId = null, preselectCustId = null, presetType = null, presetIn = null, presetOut = null) => {
      const profileEl = document.getElementById('roomProfileModal');
      const openNow = () => {
        const booking = bId ? data.bookings.find((b) => String(b.id) === String(bId)) : null;
        document.getElementById('bf-booking-id').value = bId || '';

        // Populate Room Select (locked to booking room when editing; shows available rooms when creating)
        const roomSel = document.getElementById('bf-room-id');
        if (booking) {
          roomSel.innerHTML = `<option value="${escHtml(booking.roomId)}">ห้อง ${escHtml(booking.roomId)}</option>`;
          roomSel.value = booking.roomId;
          roomSel.disabled = true;
        } else {
          const candidates = data.rooms.filter((r) => r.status === 'available' || r.id === roomId);
          roomSel.innerHTML = candidates.map((r) => `<option value="${escHtml(r.id)}">ห้อง ${escHtml(r.id)} (${escHtml(r.building)})</option>`).join('');
          roomSel.disabled = false;
          if (roomId && candidates.some((r) => r.id === roomId)) roomSel.value = roomId;
        }
        app.onBookingRoomChange();

        // Populate Customer Select
        const custSel = document.getElementById('bf-cust');
        custSel.innerHTML = '<option value="">-- กรุณาเลือกผู้เช่า --</option>' +
          data.customers.map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.name)} (${escHtml(c.phone || '-')})</option>`).join('');

        ['bf-room', 'bf-cust', 'bf-checkin', 'bf-daily', 'bf-amount'].forEach((k) => setFieldError(k, ''));

        const today = new Date().toISOString().slice(0, 10);
        if (booking) {
          custSel.value = String(booking.customerId);
          document.getElementById('bf-type').value = booking.type || 'monthly';
          document.getElementById('bf-occupants').value = booking.occupants || 1;
          document.getElementById('bf-price').value = booking.rentPrice;
          document.getElementById('bf-deposit').value = booking.deposit || 0;
          document.getElementById('bf-other').value = booking.otherCost || 0;
          document.getElementById('bf-discount').value = booking.discount || 0;
          document.getElementById('bf-checkin').value = booking.checkInDate || today;
          document.getElementById('bf-in').value = booking.checkInDate || today;
          document.getElementById('bf-out').value = booking.checkOutDate || addDaysIso(booking.checkInDate || today, booking.nights || 1);
          document.getElementById('bf-remarks').value = booking.remarks || '';
        } else {
          custSel.value = preselectCustId ? String(preselectCustId) : '';
          document.getElementById('bf-type').value = presetType || 'monthly';
          document.getElementById('bf-occupants').value = 1;
          document.getElementById('bf-price').value = (presetType === 'daily' ? data.config.dailyRate : data.config.monthlyRent) || 0;
          document.getElementById('bf-deposit').value = data.config.deposit || 0;
          document.getElementById('bf-other').value = 0;
          document.getElementById('bf-discount').value = 0;
          document.getElementById('bf-checkin').value = presetIn || today;
          document.getElementById('bf-in').value = presetIn || today;
          document.getElementById('bf-out').value = presetOut || addDaysIso(presetIn || today, 1);
          document.getElementById('bf-remarks').value = '';
        }

        app.toggleBfFields(false);
        app.calcBfTotal();
        global.bootstrap.Modal.getOrCreateInstance(document.getElementById('bookingFormModal')).show();
      };

      if (profileEl && profileEl.classList.contains('show')) {
        profileEl.addEventListener('hidden.bs.modal', openNow, { once: true });
        global.bootstrap.Modal.getInstance(profileEl)?.hide();
      } else {
        openNow();
      }
    },

    onBookingRoomChange: () => {
      const rId = document.getElementById('bf-room-id')?.value || '';
      const bId = document.getElementById('bf-booking-id')?.value || '';
      const titleEl = document.getElementById('bookingModalTitle');
      if (titleEl) {
        titleEl.textContent = bId ? `แก้ไขสัญญาเข้าพัก — ห้อง ${rId}` : `ฟอร์มจองและเข้าพัก — ห้อง ${rId}`;
      }
    },

    openCustomerFromBooking: () => {
      const bookingEl = document.getElementById('bookingFormModal');
      state.pendingBookingReturn = true;
      state.pendingBookingRoomId = document.getElementById('bf-room-id')?.value || '';
      if (bookingEl && bookingEl.classList.contains('show')) {
        bookingEl.addEventListener('hidden.bs.modal', () => app.openCustomerModal(null), { once: true });
        global.bootstrap.Modal.getInstance(bookingEl)?.hide();
      } else {
        app.openCustomerModal(null);
      }
    },

    toggleBfFields: (resetDefaultPrice = true) => {
      const type = document.getElementById('bf-type').value;
      const isDaily = type === 'daily';
      document.getElementById('bf-monthly-date-wrap').classList.toggle('d-none', isDaily);
      document.getElementById('bf-daily-dates').classList.toggle('d-none', !isDaily);
      document.getElementById('bf-price-label').textContent = isDaily ? 'ค่าเช่าห้อง (บาท/คืน)' : 'ค่าเช่าห้อง (บาท/เดือน)';

      if (resetDefaultPrice && !document.getElementById('bf-booking-id').value) {
        document.getElementById('bf-price').value = isDaily ? (data.config.dailyRate || 500) : (data.config.monthlyRent || 3500);
      }
      app.calcBfTotal();
    },

    calcBfTotal: () => {
      const type = document.getElementById('bf-type').value;
      const rate = parseFloat(document.getElementById('bf-price').value) || 0;
      const dep = parseFloat(document.getElementById('bf-deposit').value) || 0;
      const other = parseFloat(document.getElementById('bf-other').value) || 0;
      const dis = parseFloat(document.getElementById('bf-discount').value) || 0;
      const formulaEl = document.getElementById('bf-total-formula');
      const nightsLabel = document.getElementById('bf-nights-label');

      let rentSubtotal = rate;
      if (type === 'daily') {
        const inDate = document.getElementById('bf-in').value;
        const outDate = document.getElementById('bf-out').value;
        const nights = diffDays(inDate, outDate);
        if (nights <= 0) {
          setFieldError('bf-daily', 'วันที่เช็คเอาท์ต้องอยู่หลังวันที่เช็คอินอย่างน้อย 1 คืน');
          if (nightsLabel) nightsLabel.textContent = 'จำนวนคืนไม่ถูกต้อง';
          rentSubtotal = rate;
        } else {
          setFieldError('bf-daily', '');
          if (nightsLabel) nightsLabel.textContent = `จำนวน ${nights} คืน × ${rate.toLocaleString()} บาท = ${(nights * rate).toLocaleString()} บาท`;
          rentSubtotal = nights * rate;
        }
        if (formulaEl) formulaEl.textContent = `ค่าห้อง (${Math.max(1, nights)} คืน) + ประกัน + อื่นๆ - ส่วนลด`;
      } else {
        setFieldError('bf-daily', '');
        if (formulaEl) formulaEl.textContent = 'ค่าเช่ารายเดือน + ประกัน + อื่นๆ - ส่วนลด';
      }

      const net = Math.max(0, rentSubtotal + dep + other - dis);
      document.getElementById('bf-total-display').textContent = `${net.toLocaleString()} บาท`;
    },

    saveBooking: (e) => {
      e.preventDefault();
      const btn = document.getElementById('bf-submit-btn');
      const rId = document.getElementById('bf-room-id').value;
      const bId = document.getElementById('bf-booking-id').value;
      const cId = document.getElementById('bf-cust').value;
      const type = document.getElementById('bf-type').value;
      const occupants = parseInt(document.getElementById('bf-occupants').value, 10);
      const price = parseFloat(document.getElementById('bf-price').value);
      const deposit = parseFloat(document.getElementById('bf-deposit').value || '0');
      const otherCost = parseFloat(document.getElementById('bf-other').value || '0');
      const discount = parseFloat(document.getElementById('bf-discount').value || '0');

      ['bf-room', 'bf-cust', 'bf-checkin', 'bf-daily', 'bf-amount'].forEach((k) => setFieldError(k, ''));
      let bad = false;

      if (!rId) { setFieldError('bf-room', 'กรุณาเลือกห้องพัก'); bad = true; }
      if (!cId) { setFieldError('bf-cust', 'กรุณาเลือกหรือเพิ่มผู้เช่า'); bad = true; }
      if (!Number.isFinite(occupants) || occupants < 1) { setFieldError('bf-amount', 'จำนวนผู้เข้าพักต้องอย่างน้อย 1 คน'); bad = true; }
      if (!Number.isFinite(price) || price < 0 || deposit < 0 || otherCost < 0 || discount < 0) {
        setFieldError('bf-amount', 'ตัวเลขค่าเช่า ประกัน ค่าบริการ และส่วนลดต้องไม่ติดลบ');
        bad = true;
      }

      let checkInDateStr = '';
      let checkOutDateStr = null;
      let nights = null;
      let effectiveRent = price;

      if (type === 'daily') {
        const inStr = document.getElementById('bf-in').value;
        const outStr = document.getElementById('bf-out').value;
        const n = diffDays(inStr, outStr);
        if (!inStr || !outStr || n <= 0) {
          setFieldError('bf-daily', 'กรุณาระบุวันเช็คอินและวันเช็คเอาท์ให้ถูกต้อง (อย่างน้อย 1 คืน)');
          bad = true;
        } else {
          checkInDateStr = inStr;
          checkOutDateStr = outStr;
          nights = n;
          effectiveRent = price * n;
        }
      } else {
        checkInDateStr = document.getElementById('bf-checkin').value;
        if (!checkInDateStr) { setFieldError('bf-checkin', 'กรุณาระบุวันที่เริ่มเข้าพัก'); bad = true; }
      }

      if (!bad && discount > effectiveRent) {
        setFieldError('bf-amount', 'ส่วนลดต้องไม่มากกว่าค่าเช่าห้องรวม');
        bad = true;
      }

      if (bad) { soundFX.warning(); return; }

      btn.disabled = true;
      try {
        const checkInDate = new Date(checkInDateStr + 'T00:00:00');
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const newStatus = checkInDate > today ? 'booked' : 'active';
        const roomStatus = checkInDate > today ? 'booked' : 'occupied';

        const payload = {
          id: bId ? parseInt(bId, 10) : Date.now(),
          roomId: rId,
          customerId: cId,
          type,
          occupants,
          rentPrice: effectiveRent,
          deposit,
          otherCost,
          discount,
          checkInDate: checkInDateStr,
          checkOutDate: checkOutDateStr,
          nights,
          remarks: (document.getElementById('bf-remarks').value || '').trim(),
          status: newStatus
        };

        if (bId) {
          const idx = data.bookings.findIndex((b) => String(b.id) === String(bId));
          if (idx > -1) data.bookings[idx] = Object.assign({}, data.bookings[idx], payload);
          else data.bookings.push(payload);
        } else {
          data.bookings.push(payload);
        }

        let billsUpdated = false;
        data.bills.forEach((bill) => {
          if (bill.roomId === rId && bill.status === 'unpaid') {
            bill.rent = Math.max(0, payload.rentPrice - payload.discount);
            bill.otherCost = payload.otherCost;
            bill.total = bill.rent + bill.otherCost + (bill.elec ? bill.elec.total : 0) + (bill.water ? bill.water.total : 0);
            billsUpdated = true;
          }
        });

        const rIdx = data.rooms.findIndex((r) => r.id === rId);
        if (rIdx > -1) data.rooms[rIdx].status = roomStatus;

        db.save('bookings', data.bookings);
        db.save('rooms', data.rooms);
        if (billsUpdated) db.save('bills', data.bills);

        global.bootstrap.Modal.getInstance(document.getElementById('bookingFormModal'))?.hide();
        toast('บันทึกการเข้าพักสำเร็จ', `ห้อง ${rId} อัปเดตสถานะเรียบร้อยแล้ว`, 'success');
        app.renderCurrentView();
      } finally {
        btn.disabled = false;
      }
    },

    processMoveOut: async (rid) => {
      const confirmed = await uiDialog.confirm('ยืนยันการย้ายออก / ยกเลิกจอง', `ต้องการเปลี่ยนห้อง ${rid} กลับเป็นสถานะว่างหรือไม่?`, 'ยืนยัน', 'warning', true);
      if (!confirmed) return;
      const bIdx = data.bookings.findIndex((b) => b.roomId === rid && (b.status === 'active' || b.status === 'booked'));
      if (bIdx > -1) data.bookings[bIdx].status = 'completed';
      const rIdx = data.rooms.findIndex((r) => r.id === rid);
      if (rIdx > -1) data.rooms[rIdx].status = 'available';
      db.save('bookings', data.bookings);
      db.save('rooms', data.rooms);
      global.bootstrap.Modal.getInstance(document.getElementById('roomProfileModal'))?.hide();
      toast('ดำเนินการสำเร็จ', `ห้อง ${rid} พร้อมเปิดรับผู้เช่าใหม่แล้ว`, 'info');
      app.renderCurrentView();
    },

    setMaintenance: (rid) => {
      const room = data.rooms.find((r) => r.id === rid);
      if (!room) return;
      room.status = 'maintenance';
      db.save('rooms', data.rooms);
      global.bootstrap.Modal.getInstance(document.getElementById('roomProfileModal'))?.hide();
      toast('ปรับสถานะแล้ว', `ห้อง ${rid} อยู่ระหว่างปรับปรุง`, 'info');
      app.renderCurrentView();
    },

    setAvailable: (rid) => {
      const room = data.rooms.find((r) => r.id === rid);
      if (!room) return;
      room.status = 'available';
      db.save('rooms', data.rooms);
      global.bootstrap.Modal.getInstance(document.getElementById('roomProfileModal'))?.hide();
      toast('เปิดห้องสำเร็จ', `ห้อง ${rid} พร้อมเข้าพักแล้ว`, 'success');
      app.renderCurrentView();
    },

    // --- CUSTOMERS (REAL DOCUMENT UPLOAD & PREVIEW) ---
    clearCustomerSearch: () => {
      const el = document.getElementById('cust-search');
      if (el) el.value = '';
      app.renderCustomers();
    },

    renderCustomers: () => {
      const search = (document.getElementById('cust-search').value || '').toLowerCase().trim();
      const tbody = document.getElementById('customerTableBody');

      if (data.customers.length === 0) {
        tbody.innerHTML = `
          <tr><td colspan="7">
            <div class="empty-state py-4">
              <div class="empty-state-icon"><i class="fas fa-users" aria-hidden="true"></i></div>
              <div class="fw-semibold mb-1">ยังไม่มีข้อมูลผู้เช่าในระบบ</div>
              <div class="small text-muted-token mb-3">เพิ่มข้อมูลผู้เช่าเพื่อนำไปผูกกับการจองและออกบิล</div>
              <button type="button" class="btn btn-primary btn-sm" onclick="app.openCustomerModal()"><i class="fas fa-user-plus" aria-hidden="true"></i> เพิ่มผู้เช่าคนแรก</button>
            </div>
          </td></tr>`;
        app.renderPager(0, 1, 'cust-pagination', 'renderCustomers');
        return;
      }

      const filtered = data.customers.filter((c) =>
        (c.name || '').toLowerCase().includes(search) ||
        (c.phone || '').includes(search) ||
        (c.idcard && c.idcard.includes(search))
      );

      if (filtered.length === 0) {
        tbody.innerHTML = `
          <tr><td colspan="7">
            <div class="empty-state py-4">
              <div class="fw-semibold mb-1">ไม่พบผู้เช่าที่ตรงกับ "${escHtml(search)}"</div>
              <button type="button" class="btn btn-surface btn-sm mt-2" onclick="app.clearCustomerSearch()">ล้างคำค้นหา</button>
            </div>
          </td></tr>`;
        app.renderPager(0, 1, 'cust-pagination', 'renderCustomers');
        return;
      }

      const maxPage = Math.max(1, Math.ceil(filtered.length / state.limit));
      state.page.customers = Math.min(Math.max(1, state.page.customers), maxPage);
      const display = app.paginate(filtered, state.page.customers);

      tbody.innerHTML = display.map((c) => {
        const bk = data.bookings.find((b) => String(b.customerId) === String(c.id) && (b.status === 'active' || b.status === 'booked'));
        const hasRealDoc = Boolean(c.document && (c.document.startsWith('data:') || c.document.startsWith('http')));
        const docCell = hasRealDoc
          ? `<button type="button" class="btn btn-surface btn-sm" onclick="app.previewCustomerDoc(${c.id})"><i class="fas fa-file-image text-success-ink" aria-hidden="true"></i> ดูเอกสาร</button>`
          : '<span class="text-muted-token small">ไม่มี</span>';

        return `
          <tr>
            <td>
              <div class="fw-semibold">${escHtml(c.name)}</div>
              <div class="text-muted-token num" style="font-size:0.75rem;">ID: ${escHtml(c.id)}</div>
            </td>
            <td class="num">${escHtml(c.phone || '-')}</td>
            <td class="num">${escHtml(c.idcard || '-')}</td>
            <td>${bk ? `<span class="status-badge status-occupied">${escHtml(bk.roomId)}</span>` : '<span class="text-muted-token">-</span>'}</td>
            <td class="num">${bk ? escHtml(formatThaiDate(bk.checkInDate)) : '-'}</td>
            <td class="text-center">${docCell}</td>
            <td class="text-end">
              <div class="action-group">
                <button type="button" class="btn btn-surface btn-icon" onclick="app.openCustomerModal(${c.id})" aria-label="แก้ไขข้อมูล ${escHtml(c.name)}" title="แก้ไข">
                  <i class="fas fa-edit text-primary-ink" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn btn-surface btn-icon" onclick="app.showCustomerBillHistory(${c.id})" aria-label="ประวัติบิล ${escHtml(c.name)}" title="ประวัติบิล">
                  <i class="fas fa-file-invoice text-info-ink" aria-hidden="true"></i>
                </button>
              </div>
            </td>
          </tr>`;
      }).join('');

      app.renderPager(filtered.length, state.page.customers, 'cust-pagination', 'renderCustomers');
    },

    openCustomerModal: (id = null) => {
      document.getElementById('cust-id').value = id || '';
      ['cust-name', 'cust-phone', 'cust-idcard', 'cust-doc'].forEach((k) => setFieldError(k, ''));
      document.getElementById('cust-doc').value = '';
      currentCustomerDocData = '';

      const existing = id ? data.customers.find((x) => String(x.id) === String(id)) : null;
      document.getElementById('customerModalTitle').textContent = existing ? 'แก้ไขข้อมูลผู้เช่า' : 'เพิ่มผู้เช่าใหม่';
      document.getElementById('cust-name').value = existing ? (existing.name || '') : '';
      document.getElementById('cust-phone').value = existing ? (existing.phone || '') : '';
      document.getElementById('cust-idcard').value = existing ? (existing.idcard || '') : '';

      const docBox = document.getElementById('cust-doc-current');
      if (existing && existing.document && (existing.document.startsWith('data:') || existing.document.startsWith('http'))) {
        currentCustomerDocData = existing.document;
        docBox.classList.remove('d-none');
        docBox.innerHTML = `
          <div class="surface-inset p-2 d-flex justify-content-between align-items-center gap-2">
            <span class="small text-success-ink"><i class="fas fa-check-circle me-1" aria-hidden="true"></i>มีเอกสารแนบไว้แล้ว</span>
            <div class="d-flex gap-2">
              <button type="button" class="btn btn-surface btn-sm" onclick="app.previewCustomerDoc(${existing.id})">ดูไฟล์</button>
              <button type="button" class="btn btn-outline-danger btn-sm" onclick="app.removeCurrentCustomerDoc()">ลบแนบ</button>
            </div>
          </div>`;
      } else {
        docBox.classList.add('d-none');
        docBox.innerHTML = '';
      }

      global.bootstrap.Modal.getOrCreateInstance(document.getElementById('customerModal')).show();
    },

    removeCurrentCustomerDoc: () => {
      currentCustomerDocData = '';
      const docBox = document.getElementById('cust-doc-current');
      if (docBox) { docBox.classList.add('d-none'); docBox.innerHTML = ''; }
    },

    previewCustomerDoc: (custId) => {
      const c = data.customers.find((x) => String(x.id) === String(custId));
      if (!c || !c.document) return;
      document.getElementById('docPreviewTitle').textContent = `เอกสารแนบ — ${c.name}`;
      const body = document.getElementById('docPreviewBody');
      if (c.document.startsWith('data:application/pdf')) {
        body.innerHTML = `
          <iframe src="${escHtml(c.document)}" title="เอกสาร PDF" style="width:100%;height:65vh;border:1px solid var(--border-subtle);border-radius:12px;"></iframe>
          <div class="mt-3"><a class="btn btn-primary btn-sm" href="${escHtml(c.document)}" download="document_${escHtml(c.id)}.pdf">ดาวน์โหลด PDF</a></div>`;
      } else {
        body.innerHTML = `
          <img src="${escHtml(c.document)}" alt="สำเนาเอกสารของ ${escHtml(c.name)}" class="doc-preview-img">
          <div class="mt-3"><a class="btn btn-primary btn-sm" href="${escHtml(c.document)}" download="document_${escHtml(c.id)}.jpg">ดาวน์โหลดรูปภาพ</a></div>`;
      }
      global.bootstrap.Modal.getOrCreateInstance(document.getElementById('docPreviewModal')).show();
    },

    saveCustomer: async (e) => {
      e.preventDefault();
      const btn = document.getElementById('cust-submit-btn');
      const id = document.getElementById('cust-id').value;
      const name = (document.getElementById('cust-name').value || '').trim();
      const phoneRaw = (document.getElementById('cust-phone').value || '').trim();
      const idcardRaw = (document.getElementById('cust-idcard').value || '').trim();
      const fileInput = document.getElementById('cust-doc');

      ['cust-name', 'cust-phone', 'cust-idcard', 'cust-doc'].forEach((k) => setFieldError(k, ''));
      let bad = false;
      if (!name) { setFieldError('cust-name', 'กรุณากรอกชื่อ-นามสกุล'); bad = true; }
      const phoneDigits = phoneRaw.replace(/[^0-9]/g, '');
      if (phoneRaw && (phoneDigits.length < 9 || phoneDigits.length > 10)) {
        setFieldError('cust-phone', 'เบอร์โทรศัพท์ต้องเป็นตัวเลข 9–10 หลัก');
        bad = true;
      }
      const idDigits = idcardRaw.replace(/[^0-9]/g, '');
      if (idcardRaw && idDigits.length !== 13) {
        setFieldError('cust-idcard', 'เลขประจำตัวประชาชนต้องครบ 13 หลัก');
        bad = true;
      }
      if (bad) { soundFX.warning(); return; }

      btn.disabled = true;
      try {
        let docData = currentCustomerDocData;
        if (fileInput.files && fileInput.files[0]) {
          docData = await compressFileToDataUrl(fileInput.files[0]);
        }

        const payload = {
          id: id ? parseInt(id, 10) : Date.now(),
          name,
          phone: phoneDigits || phoneRaw,
          idcard: idDigits || idcardRaw,
          document: docData || ''
        };

        if (id) {
          const idx = data.customers.findIndex((c) => String(c.id) === String(id));
          if (idx > -1) data.customers[idx] = payload;
          else data.customers.push(payload);
        } else {
          data.customers.push(payload);
        }

        db.save('customers', data.customers);
        const custModalEl = document.getElementById('customerModal');
        const returnToBooking = state.pendingBookingReturn;
        const targetRoomId = state.pendingBookingRoomId;
        state.pendingBookingReturn = false;

        if (returnToBooking && custModalEl) {
          custModalEl.addEventListener('hidden.bs.modal', () => {
            app.openBookingForm(targetRoomId, null, payload.id);
          }, { once: true });
        }

        global.bootstrap.Modal.getInstance(custModalEl)?.hide();
        toast('บันทึกข้อมูลผู้เช่าแล้ว', payload.name, 'success');
        app.renderCustomers();
      } catch (err) {
        setFieldError('cust-doc', err.message || 'แนบไฟล์ไม่สำเร็จ');
        soundFX.warning();
      } finally {
        btn.disabled = false;
      }
    },

    // --- UTILITIES (FIXED FILTER + RESPONSIVE CARDS + VISIBLE ENTER SAVE) ---
    renderUtilities: () => {
      const month = document.getElementById('meterMonth').value || new Date().toISOString().slice(0, 7);
      const [cy, cm] = month.split('-').map(Number);
      let py = cy, pm = cm - 1;
      if (pm === 0) { pm = 12; py--; }
      const prevMonthStr = `${py}-${String(pm).padStart(2, '0')}`;

      const clrBtn = document.getElementById('clear-util-filter');
      if (clrBtn) {
        clrBtn.classList.toggle('d-none', !state.filterRoomUtil);
        if (state.filterRoomUtil) {
          clrBtn.innerHTML = `<i class="fas fa-times" aria-hidden="true"></i> ล้างการกรองห้อง ${escHtml(state.filterRoomUtil)}`;
        }
      }

      // Always rebuild building options cleanly with consistent value=""
      const utilBFilterEl = document.getElementById('utilBuildingFilter');
      if (utilBFilterEl) {
        const prevVal = utilBFilterEl.value;
        utilBFilterEl.innerHTML = '<option value="">ทุกอาคาร</option>' +
          data.buildings.map((b) => `<option value="${escHtml(b.name)}">อาคาร ${escHtml(b.name)}</option>`).join('');
        utilBFilterEl.value = prevVal && data.buildings.some((b) => b.name === prevVal) ? prevVal : '';
      }

      // Only active occupied leases (fixes booked denominator mismatch)
      let activeRows = data.rooms
        .map((r) => ({ room: r, booking: data.bookings.find((b) => b.roomId === r.id && b.status === 'active') }))
        .filter((x) => x.room.status === 'occupied' && Boolean(x.booking));

      if (state.filterRoomUtil) activeRows = activeRows.filter((x) => x.room.id === state.filterRoomUtil);
      const bFilter = utilBFilterEl ? utilBFilterEl.value : '';
      if (bFilter) activeRows = activeRows.filter((x) => x.room.building === bFilter);

      const searchQ = (document.getElementById('utilRoomSearch')?.value || '').toLowerCase().trim();
      if (searchQ) {
        activeRows = activeRows.filter(({ room, booking }) => {
          const c = data.customers.find((x) => String(x.id) === String(booking.customerId));
          return room.id.toLowerCase().includes(searchQ) || (c && c.name.toLowerCase().includes(searchQ));
        });
      }

      activeRows.sort((a, b) => a.room.id.localeCompare(b.room.id, undefined, { numeric: true, sensitivity: 'base' }));

      const recordedCount = activeRows.filter(({ room }) => data.bills.some((b) => b.roomId === room.id && b.month === month)).length;
      const progEl = document.getElementById('util-progress-count');
      if (progEl) progEl.textContent = `${recordedCount} / ${activeRows.length} ห้อง`;

      const container = document.getElementById('meterListContainer');
      if (activeRows.length === 0) {
        container.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon"><i class="fas fa-bolt" aria-hidden="true"></i></div>
            <div class="fw-semibold mb-1">ไม่พบห้องที่มีผู้เช่าเข้าพักอยู่</div>
            <div class="small text-muted-token mb-3">${state.filterRoomUtil || bFilter || searchQ ? 'ลองล้างตัวกรองเพื่อดูห้องทั้งหมด' : 'เช็คอินผู้เช่าเข้าห้องพักก่อนจดมิเตอร์'}</div>
            ${state.filterRoomUtil || bFilter || searchQ
              ? '<button type="button" class="btn btn-surface btn-sm" onclick="app.resetUtilityFilters()">ล้างตัวกรอง</button>'
              : '<button type="button" class="btn btn-primary btn-sm" onclick="app.nav(\'buildings\')">ไปหน้าห้องพัก</button>'}
          </div>`;
        app.renderPager(0, 1, 'util-pagination', 'renderUtilities');
        state.dirtyMeters = false;
        return;
      }

      const maxPage = Math.max(1, Math.ceil(activeRows.length / state.limit));
      state.page.utils = Math.min(Math.max(1, state.page.utils), maxPage);
      const display = app.paginate(activeRows, state.page.utils);

      container.innerHTML = display.map(({ room: r, booking }) => {
        const bill = data.bills.find((b) => b.roomId === r.id && b.month === month);
        const prevBill = data.bills.find((b) => b.roomId === r.id && b.month === prevMonthStr);
        const ep = bill ? bill.elec.prev : (prevBill ? prevBill.elec.curr : '');
        const ec = bill ? bill.elec.curr : '';
        const wp = bill ? bill.water.prev : (prevBill ? prevBill.water.curr : '');
        const wc = bill ? bill.water.curr : '';
        const cust = data.customers.find((c) => String(c.id) === String(booking.customerId));
        const custName = cust ? cust.name : '-';
        const custId = cust ? cust.id : '';
        const statusHtml = bill
          ? '<span class="status-badge status-paid meter-status-badge">บันทึกแล้ว</span>'
          : '<span class="status-badge status-unpaid meter-status-badge">รอจด</span>';

        return `
          <div class="meter-item meter-row" id="meter-row-${escHtml(r.id)}"
               data-room="${escHtml(r.id)}" data-occupants="${escHtml(booking.occupants || 1)}"
               data-rent="${escHtml(booking.rentPrice)}" data-discount="${escHtml(booking.discount || 0)}"
               data-other="${escHtml(booking.otherCost || 0)}" data-cust="${escHtml(custName)}" data-cust-id="${escHtml(custId)}">
            <div>
              <div class="d-flex align-items-center gap-2 mb-1">
                <span class="status-badge status-occupied fw-bold">${escHtml(r.id)}</span>
                <span class="fw-semibold">${escHtml(custName)}</span>
              </div>
              <div class="small text-muted-token num">${escHtml(booking.occupants || 1)} คน | ค่าเช่า ${Math.max(0, Number(booking.rentPrice || 0) - Number(booking.discount || 0)).toLocaleString()} บ.</div>
            </div>

            <div>
              <div class="small fw-semibold text-primary-ink mb-1"><i class="fas fa-bolt me-1" aria-hidden="true"></i>ค่าไฟฟ้า</div>
              <div class="meter-pair">
                <div>
                  <label class="form-label mb-1">ไฟเดิม</label>
                  <input type="number" min="0" step="any" class="form-control num ep" aria-label="มิเตอร์ไฟเดิมห้อง ${escHtml(r.id)}" value="${escHtml(ep)}" placeholder="0" oninput="app.calculateLiveRow(this, true)" onkeydown="app.handleMeterKeyNav(event, this, 'ec', '${escJs(r.id)}')">
                </div>
                <div>
                  <label class="form-label mb-1">ไฟใหม่</label>
                  <input type="number" min="0" step="any" class="form-control num ec fw-semibold" aria-label="มิเตอร์ไฟใหม่ห้อง ${escHtml(r.id)}" value="${escHtml(ec)}" placeholder="เลขใหม่" oninput="app.calculateLiveRow(this, true)" onkeydown="app.handleMeterKeyNav(event, this, 'wp', '${escJs(r.id)}')">
                </div>
              </div>
              <div class="live-elec-calc small mt-1 num text-muted-token">-</div>
            </div>

            <div>
              <div class="small fw-semibold text-info-ink mb-1"><i class="fas fa-tint me-1" aria-hidden="true"></i>ค่าน้ำประปา</div>
              <div class="meter-pair">
                <div>
                  <label class="form-label mb-1">น้ำเดิม</label>
                  <input type="number" min="0" step="any" class="form-control num wp" aria-label="มิเตอร์น้ำเดิมห้อง ${escHtml(r.id)}" value="${escHtml(wp)}" placeholder="0" oninput="app.calculateLiveRow(this, true)" onkeydown="app.handleMeterKeyNav(event, this, 'wc', '${escJs(r.id)}')">
                </div>
                <div>
                  <label class="form-label mb-1">น้ำใหม่</label>
                  <input type="number" min="0" step="any" class="form-control num wc fw-semibold" aria-label="มิเตอร์น้ำใหม่ห้อง ${escHtml(r.id)}" value="${escHtml(wc)}" placeholder="เลขใหม่" oninput="app.calculateLiveRow(this, true)" onkeydown="app.handleMeterKeyNav(event, this, 'nextRow', '${escJs(r.id)}')">
                </div>
              </div>
              <div class="live-water-calc small mt-1 num text-muted-token">-</div>
            </div>

            <div class="d-flex flex-column align-items-stretch gap-2">
              <div class="text-center">${statusHtml}</div>
              <button type="button" class="btn btn-primary btn-sm" onclick="app.saveSingleMeterRow('${escJs(r.id)}', true)">
                <i class="fas fa-save" aria-hidden="true"></i> บันทึก
              </button>
            </div>
          </div>`;
      }).join('');

      document.querySelectorAll('.meter-row').forEach((row) => {
        const ec = row.querySelector('.ec');
        if (ec) app.calculateLiveRow(ec, false);
      });
      state.dirtyMeters = false;
      app.renderPager(activeRows.length, state.page.utils, 'util-pagination', 'renderUtilities');
    },

    resetUtilityFilters: () => {
      state.filterRoomUtil = null;
      const bf = document.getElementById('utilBuildingFilter');
      const rs = document.getElementById('utilRoomSearch');
      if (bf) bf.value = '';
      if (rs) rs.value = '';
      app.renderUtilities();
    },

    handleMeterKeyNav: (e, inputEl, nextTarget, roomId) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const row = inputEl.closest('.meter-row');
      if (!row) return;
      if (nextTarget === 'ec' || nextTarget === 'wp' || nextTarget === 'wc') {
        const target = row.querySelector('.' + nextTarget);
        if (target) { target.focus(); target.select(); }
      } else if (nextTarget === 'nextRow') {
        const ok = app.saveSingleMeterRow(roomId, true, false);
        if (!ok) return;
        const nextRow = row.nextElementSibling;
        if (nextRow && nextRow.classList.contains('meter-row')) {
          const nextEc = nextRow.querySelector('.ec');
          if (nextEc) { nextEc.focus(); nextEc.select(); }
        }
      }
    },

    calculateLiveRow: (inputEl, markDirty = false) => {
      if (markDirty) state.dirtyMeters = true;
      const row = inputEl.closest('.meter-row');
      if (!row) return;
      const epEl = row.querySelector('.ep');
      const ecEl = row.querySelector('.ec');
      const wpEl = row.querySelector('.wp');
      const wcEl = row.querySelector('.wc');
      const occupants = parseInt(row.getAttribute('data-occupants'), 10) || 1;
      const elecDiv = row.querySelector('.live-elec-calc');
      const waterDiv = row.querySelector('.live-water-calc');

      epEl.classList.remove('is-invalid');
      ecEl.classList.remove('is-invalid');
      wpEl.classList.remove('is-invalid');
      wcEl.classList.remove('is-invalid');

      if (ecEl.value.trim() !== '') {
        const ep = epEl.value.trim() !== '' ? parseFloat(epEl.value) : 0;
        const ec = parseFloat(ecEl.value);
        if (ep < 0 || ec < ep) {
          ecEl.classList.add('is-invalid');
          elecDiv.innerHTML = '<span class="text-danger-ink fw-semibold">เลขไฟใหม่ต้องไม่น้อยกว่าเลขเดิม</span>';
        } else {
          const units = ec - ep;
          const cost = units * (data.config.elecRate || 8);
          elecDiv.innerHTML = `<span class="text-success-ink">${units} หน่วย = ${cost.toLocaleString()} บาท</span>`;
        }
      } else {
        elecDiv.textContent = '-';
      }

      if (wcEl.value.trim() !== '') {
        const wp = wpEl.value.trim() !== '' ? parseFloat(wpEl.value) : 0;
        const wc = parseFloat(wcEl.value);
        if (wp < 0 || wc < wp) {
          wcEl.classList.add('is-invalid');
          waterDiv.innerHTML = '<span class="text-danger-ink fw-semibold">เลขน้ำใหม่ต้องไม่น้อยกว่าเลขเดิม</span>';
        } else {
          const units = wc - wp;
          const minWater = occupants === 1 ? 120 : 150;
          const cost = Math.max(units * (data.config.waterRate || 18), minWater);
          waterDiv.innerHTML = `<span class="text-info-ink">${units} หน่วย = ${cost.toLocaleString()} บาท (ขั้นต่ำ ${minWater})</span>`;
        }
      } else {
        waterDiv.textContent = '-';
      }
    },

    saveSingleMeterRow: (roomId, notify = true, rerender = true) => {
      const row = document.getElementById(`meter-row-${roomId}`);
      if (!row) return false;
      const month = document.getElementById('meterMonth').value;
      const occupants = parseInt(row.getAttribute('data-occupants'), 10) || 1;
      const rent = parseFloat(row.getAttribute('data-rent')) || 0;
      const discount = parseFloat(row.getAttribute('data-discount')) || 0;
      const other = parseFloat(row.getAttribute('data-other')) || 0;
      const custName = row.getAttribute('data-cust') || '-';
      const custId = row.getAttribute('data-cust-id') || '';

      const epEl = row.querySelector('.ep');
      const ecEl = row.querySelector('.ec');
      const wpEl = row.querySelector('.wp');
      const wcEl = row.querySelector('.wc');

      const ecRaw = ecEl.value.trim();
      const wcRaw = wcEl.value.trim();
      if (ecRaw === '' && wcRaw === '') {
        if (notify) toast('ยังไม่ได้กรอกเลขใหม่', `ห้อง ${roomId}: กรอกเลขมิเตอร์ไฟหรือน้ำใหม่ก่อนบันทึก`, 'warning');
        return false;
      }

      const ep = epEl.value.trim() !== '' ? parseFloat(epEl.value) : 0;
      const ec = ecRaw !== '' ? parseFloat(ecRaw) : ep;
      const wp = wpEl.value.trim() !== '' ? parseFloat(wpEl.value) : 0;
      const wc = wcRaw !== '' ? parseFloat(wcRaw) : wp;

      if (ep < 0 || wp < 0 || ec < ep || wc < wp || isNaN(ep) || isNaN(ec) || isNaN(wp) || isNaN(wc)) {
        if (ec < ep) { ecEl.classList.add('is-invalid'); ecEl.focus(); }
        if (wc < wp) { wcEl.classList.add('is-invalid'); wcEl.focus(); }
        if (notify) toast('เลขมิเตอร์ไม่ถูกต้อง', `ห้อง ${roomId}: เลขใหม่ต้องมากกว่าหรือเท่ากับเลขเดิม`, 'error');
        return false;
      }

      const idx = data.bills.findIndex((b) => b.roomId === roomId && b.month === month);
      const existing = idx > -1 ? data.bills[idx] : null;
      const elecRate = existing && existing.elec && existing.elec.rate !== undefined ? existing.elec.rate : (data.config.elecRate || 8);
      const waterRate = existing && existing.water && existing.water.rate !== undefined ? existing.water.rate : (data.config.waterRate || 18);
      const billRent = existing && existing.rent !== undefined ? existing.rent : Math.max(0, rent - discount);

      const eUnits = Math.max(0, ec - ep);
      const wUnits = Math.max(0, wc - wp);
      const minWater = occupants === 1 ? 120 : 150;
      const wTotal = Math.max(wUnits * waterRate, minWater);
      const eTotal = eUnits * elecRate;
      const total = billRent + other + eTotal + wTotal;

      const newBill = {
        id: existing ? existing.id : (Date.now() + Math.floor(Math.random() * 1000)),
        roomId,
        month,
        rent: billRent,
        otherCost: other,
        elec: { prev: ep, curr: ec, units: eUnits, rate: elecRate, total: eTotal },
        water: { prev: wp, curr: wc, units: wUnits, rate: waterRate, total: wTotal },
        total,
        status: existing ? existing.status : 'unpaid',
        tenantName: custName,
        customerId: custId || (existing ? existing.customerId : undefined)
      };
      if (!newBill.customerId) delete newBill.customerId;

      if (idx > -1) data.bills[idx] = newBill;
      else data.bills.push(newBill);

      db.save('bills', data.bills);
      state.dirtyMeters = false;

      // Immediate visible DOM status update even when rerender === false (Enter nav)
      const badgeEl = row.querySelector('.meter-status-badge');
      if (badgeEl) {
        badgeEl.className = 'status-badge status-paid meter-status-badge';
        badgeEl.textContent = 'บันทึกแล้ว';
      }

      if (notify) toast('บันทึกมิเตอร์สำเร็จ', `ห้อง ${roomId} — ยอดรวม ${total.toLocaleString()} บาท`, 'success');
      if (rerender) app.renderUtilities();
      else {
        const allRows = document.querySelectorAll('.meter-row');
        const done = Array.from(allRows).filter((r) => r.querySelector('.status-paid')).length;
        const progEl = document.getElementById('util-progress-count');
        if (progEl) progEl.textContent = `${done} / ${allRows.length} ห้อง`;
      }
      return true;
    },

    saveAllVisibleMeters: () => {
      const rows = document.querySelectorAll('.meter-row');
      let saved = 0;
      const failedRooms = [];
      rows.forEach((row) => {
        const rId = row.getAttribute('data-room');
        const ec = row.querySelector('.ec').value.trim();
        const wc = row.querySelector('.wc').value.trim();
        if (ec === '' && wc === '') return;
        const ok = app.saveSingleMeterRow(rId, false, false);
        if (ok) saved++;
        else failedRooms.push(rId);
      });

      if (saved > 0) {
        toast('บันทึกเรียบร้อย', `บันทึกมิเตอร์สำเร็จ ${saved} ห้อง` + (failedRooms.length ? ` (ข้ามห้องไม่ถูกต้อง: ${failedRooms.join(', ')})` : ''), failedRooms.length ? 'warning' : 'success');
        app.renderUtilities();
      } else if (failedRooms.length > 0) {
        uiDialog.alert('ตรวจสอบเลขมิเตอร์', `พบเลขมิเตอร์ไม่ถูกต้องในห้อง: ${failedRooms.join(', ')}`, 'warning');
      } else {
        uiDialog.alert('ยังไม่มีข้อมูลใหม่', 'กรอกเลขมิเตอร์ใหม่อย่างน้อย 1 ห้องก่อนกดบันทึก', 'info');
      }
    },

    // --- BILLING & INVOICES ---
    clearBillFilters: () => {
      document.getElementById('bill-month-filter').value = '';
      document.getElementById('bill-status-filter').value = 'all';
      document.getElementById('bill-search').value = '';
      app.renderBillingTable();
    },

    renderBillingTable: () => {
      const search = (document.getElementById('bill-search').value || '').toLowerCase().trim();
      const monthFilter = document.getElementById('bill-month-filter').value;
      const statusFilter = document.getElementById('bill-status-filter').value || 'all';
      const tbody = document.getElementById('billingTableBody');

      if (data.bills.length === 0) {
        tbody.innerHTML = `
          <tr><td colspan="8">
            <div class="empty-state py-4">
              <div class="empty-state-icon"><i class="fas fa-file-invoice-dollar" aria-hidden="true"></i></div>
              <div class="fw-semibold mb-1">ยังไม่มีรายการรอบบิลในระบบ</div>
              <div class="small text-muted-token mb-3">สร้างบิลใหม่จากการจดมิเตอร์น้ำ-ไฟ หรือปุ่มด้านบน</div>
              <button type="button" class="btn btn-primary btn-sm" onclick="app.openNewBillWithMeterModal()"><i class="fas fa-file-medical" aria-hidden="true"></i> สร้างบิลแรก</button>
            </div>
          </td></tr>`;
        app.renderPager(0, 1, 'bill-pagination', 'renderBillingTable');
        return;
      }

      const enriched = data.bills.map((b) => {
        let tName = b.tenantName || '-';
        if (tName === '-') {
          const bk = data.bookings.find((k) => k.roomId === b.roomId);
          const c = bk ? data.customers.find((x) => String(x.id) === String(bk.customerId)) : null;
          if (c) tName = c.name;
        }
        return Object.assign({}, b, { tName });
      });

      const filtered = enriched
        .filter((b) => {
          const invNo = `INV-${String(b.month).replace('-', '')}-${b.roomId}`.toLowerCase();
          const matchSearch = !search || b.roomId.toLowerCase().includes(search) || b.tName.toLowerCase().includes(search) || invNo.includes(search);
          const matchMonth = !monthFilter || b.month === monthFilter;
          const matchStatus = statusFilter === 'all' || b.status === statusFilter;
          return matchSearch && matchMonth && matchStatus;
        })
        .sort((a, b) => a.roomId.localeCompare(b.roomId, undefined, { numeric: true, sensitivity: 'base' }));

      if (filtered.length === 0) {
        tbody.innerHTML = `
          <tr><td colspan="8">
            <div class="empty-state py-4">
              <div class="fw-semibold mb-1">ไม่พบบิลตามเงื่อนไขที่กรอง</div>
              <div class="small text-muted-token mb-3">${monthFilter ? `กำลังกรองเฉพาะเดือน ${escHtml(thaiMonth(monthFilter))}` : 'ลองเปลี่ยนคำค้นหาหรือสถานะ'}</div>
              <button type="button" class="btn btn-surface btn-sm" onclick="app.clearBillFilters()">แสดงบิลทั้งหมดทุกเดือน</button>
            </div>
          </td></tr>`;
        app.renderPager(0, 1, 'bill-pagination', 'renderBillingTable');
        return;
      }

      const maxPage = Math.max(1, Math.ceil(filtered.length / state.limit));
      state.page.bills = Math.min(Math.max(1, state.page.bills), maxPage);
      const display = app.paginate(filtered, state.page.bills);

      tbody.innerHTML = display.map((b) => {
        const isPaid = b.status === 'paid';
        const invNo = `INV-${String(b.month).replace('-', '')}-${b.roomId}`;
        return `
          <tr>
            <td class="num small text-muted-token">${escHtml(invNo)}</td>
            <td class="fw-semibold text-primary-ink">${escHtml(b.roomId)}</td>
            <td>${escHtml(b.tName)}</td>
            <td class="num">${escHtml(thaiMonth(b.month))}</td>
            <td class="small num">
              <span class="text-warning-ink"><i class="fas fa-bolt" aria-hidden="true"></i> ${b.elec ? `${b.elec.curr} (${b.elec.units}u)` : '-'}</span>
              <span class="mx-1 text-muted-token">/</span>
              <span class="text-info-ink"><i class="fas fa-tint" aria-hidden="true"></i> ${b.water ? `${b.water.curr} (${b.water.units}u)` : '-'}</span>
            </td>
            <td class="text-end num fw-bold">${Number(b.total || 0).toLocaleString()}</td>
            <td class="text-center">
              <span class="status-badge ${isPaid ? 'status-paid' : 'status-unpaid'}">${isPaid ? 'ชำระแล้ว' : 'ค้างชำระ'}</span>
            </td>
            <td class="text-end">
              <div class="action-group">
                <button type="button" class="btn btn-surface btn-icon" onclick="app.openEditBillMeterModal(${b.id})" aria-label="แก้ไขบิลและมิเตอร์ห้อง ${escHtml(b.roomId)}" title="แก้บิล / มิเตอร์">
                  <i class="fas fa-bolt text-warning-ink" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn btn-surface btn-icon" onclick="app.copyBillLine(${b.id})" aria-label="คัดลอกข้อความบิลห้อง ${escHtml(b.roomId)} ส่ง LINE" title="คัดลอกส่ง LINE">
                  <i class="fab fa-line text-success-ink" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn btn-surface btn-icon" onclick="app.printInvoice(${b.id})" aria-label="ดูใบแจ้งหนี้ห้อง ${escHtml(b.roomId)}" title="ดู / พิมพ์ใบแจ้งหนี้">
                  <i class="fas fa-print text-primary-ink" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn ${isPaid ? 'btn-surface' : 'btn-success'} btn-sm" onclick="app.togglePaidStatus(${b.id})">
                  ${isPaid ? 'ตั้งเป็นค้าง' : 'รับชำระ'}
                </button>
                <button type="button" class="btn btn-surface btn-icon" onclick="app.deleteBill(${b.id})" aria-label="ลบบิลห้อง ${escHtml(b.roomId)}" title="ลบบิล">
                  <i class="fas fa-trash text-danger-ink" aria-hidden="true"></i>
                </button>
              </div>
            </td>
          </tr>`;
      }).join('');

      app.renderPager(filtered.length, state.page.bills, 'bill-pagination', 'renderBillingTable');
    },

    openNewBillWithMeterModal: () => {
      const activeRooms = data.rooms
        .filter((r) => r.status === 'occupied' && data.bookings.some((b) => b.roomId === r.id && b.status === 'active'))
        .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' }));

      if (activeRooms.length === 0) {
        return uiDialog.alert('ยังไม่มีห้องที่มีผู้เช่า', 'กรุณาเช็คอินผู้เช่าเข้าห้องพักก่อนสร้างบิล', 'info');
      }

      document.getElementById('bm-bill-id').value = '';
      document.getElementById('billMeterModalTitle').textContent = 'สร้างบิลและบันทึกมิเตอร์';
      const roomSel = document.getElementById('bm-room-id');
      roomSel.disabled = false;
      roomSel.innerHTML = activeRooms.map((r) => `<option value="${escHtml(r.id)}">ห้อง ${escHtml(r.id)}</option>`).join('');

      const monthEl = document.getElementById('bm-month');
      monthEl.disabled = false;
      monthEl.value = document.getElementById('bill-month-filter')?.value || new Date().toISOString().slice(0, 7);
      document.getElementById('bm-status').value = 'unpaid';
      setFieldError('bm', '');

      app.onBillMeterRoomChange();
      global.bootstrap.Modal.getOrCreateInstance(document.getElementById('billMeterModal')).show();
    },

    openEditBillMeterModal: (billId) => {
      const b = data.bills.find((x) => x.id === billId);
      if (!b) return;
      document.getElementById('bm-bill-id').value = String(billId);
      document.getElementById('billMeterModalTitle').textContent = `แก้ไขบิลห้อง ${b.roomId}`;

      const roomSel = document.getElementById('bm-room-id');
      roomSel.innerHTML = `<option value="${escHtml(b.roomId)}">ห้อง ${escHtml(b.roomId)}</option>`;
      roomSel.value = b.roomId;
      roomSel.disabled = true;

      // Lock month during edit so editing never duplicates another month
      const monthEl = document.getElementById('bm-month');
      monthEl.value = b.month;
      monthEl.disabled = true;

      document.getElementById('bm-status').value = b.status || 'unpaid';
      document.getElementById('bm-rent').value = b.rent !== undefined ? b.rent : (data.config.monthlyRent || 3500);
      document.getElementById('bm-elec-rate').value = b.elec && b.elec.rate !== undefined ? b.elec.rate : (data.config.elecRate || 8);
      document.getElementById('bm-water-rate').value = b.water && b.water.rate !== undefined ? b.water.rate : (data.config.waterRate || 18);
      document.getElementById('bm-elec-prev').value = b.elec ? b.elec.prev : 0;
      document.getElementById('bm-elec-curr').value = b.elec ? b.elec.curr : '';
      document.getElementById('bm-water-prev').value = b.water ? b.water.prev : 0;
      document.getElementById('bm-water-curr').value = b.water ? b.water.curr : '';
      document.getElementById('bm-tenant-name').textContent = `${b.tenantName || '-'} (ห้อง ${b.roomId})`;
      setFieldError('bm', '');

      app.calcBillMeterModalTotal();
      global.bootstrap.Modal.getOrCreateInstance(document.getElementById('billMeterModal')).show();
    },

    onBillMeterRoomChange: () => {
      const roomId = document.getElementById('bm-room-id').value;
      const month = document.getElementById('bm-month').value;
      if (!roomId || !month) return;

      const [cy, cm] = month.split('-').map(Number);
      let py = cy, pm = cm - 1;
      if (pm === 0) { pm = 12; py--; }
      const prevMonthStr = `${py}-${String(pm).padStart(2, '0')}`;

      const bk = data.bookings.find((b) => b.roomId === roomId && b.status === 'active');
      const cust = bk ? data.customers.find((c) => String(c.id) === String(bk.customerId)) : null;
      document.getElementById('bm-tenant-name').textContent = `${cust ? cust.name : '-'} (${bk ? bk.occupants || 1 : 1} คน)`;

      const existing = data.bills.find((b) => b.roomId === roomId && b.month === month);
      const prevBill = data.bills.find((b) => b.roomId === roomId && b.month === prevMonthStr);
      const defaultRent = bk ? Math.max(0, Number(bk.rentPrice || 0) - Number(bk.discount || 0)) : (data.config.monthlyRent || 3500);

      document.getElementById('bm-rent').value = existing && existing.rent !== undefined ? existing.rent : defaultRent;
      document.getElementById('bm-elec-rate').value = existing && existing.elec && existing.elec.rate !== undefined ? existing.elec.rate : (data.config.elecRate || 8);
      document.getElementById('bm-water-rate').value = existing && existing.water && existing.water.rate !== undefined ? existing.water.rate : (data.config.waterRate || 18);
      document.getElementById('bm-elec-prev').value = existing ? existing.elec.prev : (prevBill ? prevBill.elec.curr : 0);
      document.getElementById('bm-elec-curr').value = existing ? existing.elec.curr : '';
      document.getElementById('bm-water-prev').value = existing ? existing.water.prev : (prevBill ? prevBill.water.curr : 0);
      document.getElementById('bm-water-curr').value = existing ? existing.water.curr : '';
      if (existing) document.getElementById('bm-status').value = existing.status;

      app.calcBillMeterModalTotal();
    },

    calcBillMeterModalTotal: () => {
      const roomId = document.getElementById('bm-room-id').value;
      const bk = data.bookings.find((b) => b.roomId === roomId && b.status === 'active');
      const other = bk ? Number(bk.otherCost || 0) : 0;
      const occupants = bk ? (bk.occupants || 1) : 1;

      const rent = Math.max(0, parseFloat(document.getElementById('bm-rent').value) || 0);
      const elecRate = Math.max(0, parseFloat(document.getElementById('bm-elec-rate').value) || 0);
      const waterRate = Math.max(0, parseFloat(document.getElementById('bm-water-rate').value) || 0);
      const ep = parseFloat(document.getElementById('bm-elec-prev').value) || 0;
      const ecVal = document.getElementById('bm-elec-curr').value.trim();
      const wp = parseFloat(document.getElementById('bm-water-prev').value) || 0;
      const wcVal = document.getElementById('bm-water-curr').value.trim();

      let eCost = 0, wCost = 0;
      if (ecVal !== '') {
        const ec = parseFloat(ecVal);
        if (ec < ep) {
          document.getElementById('bm-elec-calc').innerHTML = '<span class="text-danger-ink fw-semibold">เลขไฟใหม่น้อยกว่าเดิม</span>';
        } else {
          const u = ec - ep;
          eCost = u * elecRate;
          document.getElementById('bm-elec-calc').innerHTML = `<span class="text-success-ink">ใช้ ${u} หน่วย = ${eCost.toLocaleString()} บาท</span>`;
        }
      } else {
        document.getElementById('bm-elec-calc').textContent = '-';
      }

      if (wcVal !== '') {
        const wc = parseFloat(wcVal);
        if (wc < wp) {
          document.getElementById('bm-water-calc').innerHTML = '<span class="text-danger-ink fw-semibold">เลขน้ำใหม่น้อยกว่าเดิม</span>';
        } else {
          const u = wc - wp;
          const minW = occupants === 1 ? 120 : 150;
          wCost = Math.max(u * waterRate, minW);
          document.getElementById('bm-water-calc').innerHTML = `<span class="text-info-ink">ใช้ ${u} หน่วย = ${wCost.toLocaleString()} บาท (ขั้นต่ำ ${minW})</span>`;
        }
      } else {
        document.getElementById('bm-water-calc').textContent = '-';
      }

      const utilTotal = eCost + wCost;
      document.getElementById('bm-rent-display').textContent = `${rent.toLocaleString()} บาท`;
      document.getElementById('bm-util-display').textContent = `${utilTotal.toLocaleString()} บาท`;
      document.getElementById('bm-total-display').textContent = `${(rent + other + utilTotal).toLocaleString()} บาท`;
    },

    saveBillWithMeter: (e) => {
      e.preventDefault();
      const billIdStr = document.getElementById('bm-bill-id').value;
      const roomId = document.getElementById('bm-room-id').value;
      const month = document.getElementById('bm-month').value;
      const status = document.getElementById('bm-status').value === 'paid' ? 'paid' : 'unpaid';

      setFieldError('bm', '');
      if (!roomId || !month) { setFieldError('bm', 'กรุณาเลือกห้องและรอบเดือน'); return; }

      const rent = parseFloat(document.getElementById('bm-rent').value);
      const elecRate = parseFloat(document.getElementById('bm-elec-rate').value);
      const waterRate = parseFloat(document.getElementById('bm-water-rate').value);
      const ep = parseFloat(document.getElementById('bm-elec-prev').value || '0');
      const ecVal = document.getElementById('bm-elec-curr').value.trim();
      const wp = parseFloat(document.getElementById('bm-water-prev').value || '0');
      const wcVal = document.getElementById('bm-water-curr').value.trim();

      if (ecVal === '' && wcVal === '') { setFieldError('bm', 'กรุณากรอกเลขมิเตอร์ไฟหรือน้ำใหม่อย่างน้อย 1 รายการ'); return; }
      const ec = ecVal !== '' ? parseFloat(ecVal) : ep;
      const wc = wcVal !== '' ? parseFloat(wcVal) : wp;

      if (rent < 0 || elecRate < 0 || waterRate < 0 || ep < 0 || wp < 0 || ec < ep || wc < wp) {
        setFieldError('bm', 'ค่าบริการต้องไม่ติดลบ และเลขมิเตอร์ใหม่ต้องไม่น้อยกว่าเลขเดิม');
        return;
      }

      const bk = data.bookings.find((b) => b.roomId === roomId && b.status === 'active');
      const existingIdx = data.bills.findIndex((b) => (billIdStr ? String(b.id) === String(billIdStr) : (b.roomId === roomId && b.month === month)));
      const existing = existingIdx > -1 ? data.bills[existingIdx] : null;
      const cust = bk ? data.customers.find((c) => String(c.id) === String(bk.customerId)) : null;
      const tenantName = (existing && existing.tenantName && existing.tenantName !== '-') ? existing.tenantName : (cust ? cust.name : '-');
      const occupants = bk ? (bk.occupants || 1) : 1;
      const other = existing && existing.otherCost !== undefined ? existing.otherCost : (bk ? Number(bk.otherCost || 0) : 0);

      const eUnits = Math.max(0, ec - ep);
      const wUnits = Math.max(0, wc - wp);
      const minW = occupants === 1 ? 120 : 150;
      const wTotal = Math.max(wUnits * waterRate, minW);
      const eTotal = eUnits * elecRate;
      const total = rent + other + eTotal + wTotal;

      const billObj = {
        id: existing ? existing.id : (Date.now() + Math.floor(Math.random() * 1000)),
        roomId,
        month,
        rent,
        otherCost: other,
        elec: { prev: ep, curr: ec, units: eUnits, rate: elecRate, total: eTotal },
        water: { prev: wp, curr: wc, units: wUnits, rate: waterRate, total: wTotal },
        total,
        status,
        tenantName
      };

      if (existingIdx > -1) data.bills[existingIdx] = billObj;
      else data.bills.push(billObj);

      db.save('bills', data.bills);
      global.bootstrap.Modal.getInstance(document.getElementById('billMeterModal'))?.hide();
      toast('บันทึกบิลสำเร็จ', `ห้อง ${roomId} (${status === 'paid' ? 'ชำระแล้ว' : 'รอชำระ'}) ยอด ${total.toLocaleString()} บาท`, 'success');
      app.renderCurrentView();
    },

    copyBillLine: async (id) => {
      const b = data.bills.find((x) => x.id === id);
      if (!b) return;
      const invNo = `INV-${String(b.month).replace('-', '')}-${b.roomId}`;
      const bank = getBankForRoom(b.roomId);
      const eRate = b.elec && b.elec.rate !== undefined ? b.elec.rate : (data.config.elecRate || 8);
      const wRate = b.water && b.water.rate !== undefined ? b.water.rate : (data.config.waterRate || 18);

      const text = [
        `ใบแจ้งหนี้ Chumchuen Homey`,
        `ประจำเดือน: ${thaiMonth(b.month)}`,
        `ห้อง: ${b.roomId} (${b.tenantName || '-'})`,
        `เลขที่: ${invNo}`,
        `--------------------`,
        `- ค่าเช่า: ${Number(b.rent || 0).toLocaleString()} บาท`,
        `- ค่าไฟ (${b.elec.units} หน่วย @ ${eRate} บ.): ${Number(b.elec.total || 0).toLocaleString()} บาท`,
        `- ค่าน้ำ (${b.water.units} หน่วย @ ${wRate} บ.): ${Number(b.water.total || 0).toLocaleString()} บาท`,
        b.otherCost > 0 ? `- อื่นๆ: ${Number(b.otherCost).toLocaleString()} บาท` : null,
        `--------------------`,
        `ยอดสุทธิ: ${Number(b.total || 0).toLocaleString()} บาท`,
        ``,
        `ช่องทางชำระเงิน:`,
        `${bank.bankName}`,
        `เลขที่บัญชี: ${bank.accNo}`,
        `ชื่อบัญชี: ${bank.accName}`,
        `แจ้งสลิปที่ Line ID: ${bank.lineId}`
      ].filter((line) => line !== null).join('\n');

      try {
        await copyToClipboard(text);
        toast('คัดลอกสำเร็จ', `คัดลอกสรุปบิลห้อง ${b.roomId} เรียบร้อยแล้ว`, 'success');
      } catch (err) {
        toast('คัดลอกไม่สำเร็จ', err.message, 'warning');
      }
    },

    exportBillsCSV: () => {
      if (data.bills.length === 0) return uiDialog.alert('ไม่มีข้อมูล', 'ยังไม่มีข้อมูลบิลสำหรับส่งออก', 'info');
      const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
      let csv = 'เลขที่บิล,ห้อง,ผู้เช่า,รอบเดือน,ค่าเช่า,ค่าไฟ,ค่าน้ำ,อื่นๆ,ยอดรวม,สถานะ\n';
      data.bills.forEach((b) => {
        const invNo = `INV-${String(b.month).replace('-', '')}-${b.roomId}`;
        csv += `${q(invNo)},${q(b.roomId)},${q(b.tenantName || '-')},${q(b.month)},${b.rent},${b.elec.total},${b.water.total},${b.otherCost || 0},${b.total},${q(b.status === 'paid' ? 'ชำระแล้ว' : 'ค้างชำระ')}\n`;
      });
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `Bills_Export_${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(link.href);
      toast('ส่งออก CSV สำเร็จ', 'ดาวน์โหลดไฟล์เรียบร้อยแล้ว', 'success');
    },

    showBillHistory: (roomId) => {
      global.bootstrap.Modal.getInstance(document.getElementById('roomProfileModal'))?.hide();
      const bills = data.bills.filter((b) => b.roomId === roomId).sort((a, c) => String(c.month).localeCompare(String(a.month)));
      app.fillHistoryTable(bills);
    },

    showCustomerBillHistory: (custId) => {
      const cust = data.customers.find((c) => String(c.id) === String(custId));
      if (!cust) return;
      const roomIds = new Set(data.bookings.filter((bk) => String(bk.customerId) === String(custId)).map((bk) => bk.roomId));
      const bills = data.bills
        .filter((b) => (b.customerId && String(b.customerId) === String(custId)) || b.tenantName === cust.name || roomIds.has(b.roomId))
        .sort((a, c) => String(c.month).localeCompare(String(a.month)));
      app.fillHistoryTable(bills);
    },

    fillHistoryTable: (bills) => {
      const tbody = document.getElementById('billHistoryBody');
      tbody.innerHTML = bills.length
        ? bills.map((b) => `
          <tr>
            <td class="num">${escHtml(thaiMonth(b.month))}</td>
            <td>${escHtml(b.tenantName || '-')}</td>
            <td class="text-end num">${Number(b.rent || 0).toLocaleString()}</td>
            <td class="text-end num">${Number((b.elec ? b.elec.total : 0) + (b.water ? b.water.total : 0)).toLocaleString()}</td>
            <td class="text-end num fw-bold">${Number(b.total || 0).toLocaleString()}</td>
            <td class="text-center"><span class="status-badge ${b.status === 'paid' ? 'status-paid' : 'status-unpaid'}">${b.status === 'paid' ? 'ชำระแล้ว' : 'ค้างชำระ'}</span></td>
          </tr>`).join('')
        : '<tr><td colspan="6" class="text-center text-muted-token py-4">ไม่พบประวัติรอบบิล</td></tr>';
      global.bootstrap.Modal.getOrCreateInstance(document.getElementById('billHistoryModal')).show();
    },

    togglePaidStatus: async (id) => {
      const bill = data.bills.find((b) => b.id === id);
      if (!bill) return;
      const next = bill.status === 'paid' ? 'unpaid' : 'paid';
      const ok = await uiDialog.confirm(
        'เปลี่ยนสถานะการชำระเงิน',
        next === 'paid' ? `ยืนยันบันทึกว่ารับชำระบิลห้อง ${bill.roomId} แล้ว?` : `ยืนยันเปลี่ยนบิลห้อง ${bill.roomId} กลับเป็นค้างชำระ?`,
        next === 'paid' ? 'ยืนยันชำระแล้ว' : 'เปลี่ยนเป็นค้างชำระ',
        'question',
        next !== 'paid'
      );
      if (!ok) return;
      bill.status = next;
      db.save('bills', data.bills);
      toast('อัปเดตสถานะแล้ว', `ห้อง ${bill.roomId}: ${next === 'paid' ? 'ชำระแล้ว' : 'ค้างชำระ'}`, 'success');
      app.renderCurrentView();
    },

    deleteBill: async (id) => {
      const ok = await uiDialog.confirm('ลบใบแจ้งหนี้?', 'รายการบิลนี้จะถูกลบถาวรและไม่สามารถกู้คืนได้', 'ลบบิล', 'warning', true);
      if (!ok) return;
      data.bills = data.bills.filter((b) => b.id !== id);
      db.save('bills', data.bills);
      global.cloud.deleteDoc('bills', id);
      toast('ลบบิลสำเร็จ', 'ลบรายการใบแจ้งหนี้แล้ว', 'info');
      app.renderCurrentView();
    },

    generateInvoiceHTML: (b) => {
      const bank = getBankForRoom(b.roomId);
      const bk = data.bookings.find((k) => k.roomId === b.roomId && k.status === 'active');
      let tenant = b.tenantName || '-';
      if (tenant === '-' && bk) {
        const c = data.customers.find((x) => String(x.id) === String(bk.customerId));
        if (c) tenant = c.name;
      }
      const invNo = `INV-${String(b.month).replace('-', '')}-${b.roomId}`;
      const eRate = b.elec && b.elec.rate !== undefined ? b.elec.rate : (data.config.elecRate || 8);
      const wRate = b.water && b.water.rate !== undefined ? b.water.rate : (data.config.waterRate || 18);

      return `
        <div class="p-4 bg-white page-break" style="font-family:'Prompt',sans-serif;color:#0f172a;max-width:760px;margin:auto;border:1px solid #e2e8f0;border-radius:12px;">
          <div class="text-center mb-4">
            <h3 class="h4 fw-bold mb-1" style="color:#0f172a;">ใบแจ้งหนี้ / ใบเสร็จรับเงิน</h3>
            <p class="mb-0" style="color:#475569;font-size:0.875rem;">Chumchuen Homey</p>
          </div>
          <div class="d-flex justify-content-between align-items-start flex-wrap gap-2 py-3 mb-3" style="border-top:1px solid #cbd5e1;border-bottom:1px solid #cbd5e1;">
            <div>
              <div style="font-size:1.1rem;font-weight:700;color:#1d4ed8;">ห้องพัก: ${escHtml(b.roomId)}</div>
              <div style="color:#475569;font-size:0.9rem;">ผู้เช่า: ${escHtml(tenant)}</div>
            </div>
            <div class="text-end">
              <div class="num" style="font-size:0.85rem;color:#475569;">เลขที่: ${escHtml(invNo)}</div>
              <div class="num" style="font-weight:600;color:#0f172a;">ประจำเดือน: ${escHtml(thaiMonth(b.month))}</div>
            </div>
          </div>
          <table style="width:100%;border-collapse:collapse;margin-bottom:20px;color:#0f172a;">
            <thead>
              <tr style="border-bottom:1px solid #cbd5e1;color:#475569;font-size:0.85rem;">
                <th style="text-align:left;padding:8px 0;">รายการ</th>
                <th style="text-align:right;padding:8px 0;">จำนวนเงิน (บาท)</th>
              </tr>
            </thead>
            <tbody>
              <tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:10px 0;">ค่าเช่าห้องพัก</td>
                <td class="num" style="text-align:right;padding:10px 0;">${Number(b.rent || 0).toLocaleString()}</td>
              </tr>
              ${b.otherCost > 0 ? `<tr style="border-bottom:1px solid #f1f5f9;"><td style="padding:10px 0;">ค่าบริการอื่นๆ</td><td class="num" style="text-align:right;padding:10px 0;">${Number(b.otherCost).toLocaleString()}</td></tr>` : ''}
              <tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:10px 0;">ค่าไฟฟ้า (${b.elec.units} หน่วย @ ${eRate} บ.)<br><span style="color:#475569;font-size:0.8rem;">มิเตอร์เดิม ${b.elec.prev} ถึงใหม่ ${b.elec.curr}</span></td>
                <td class="num" style="text-align:right;padding:10px 0;">${Number(b.elec.total || 0).toLocaleString()}</td>
              </tr>
              <tr style="border-bottom:1px solid #cbd5e1;">
                <td style="padding:10px 0;">ค่าน้ำประปา (${b.water.units} หน่วย @ ${wRate} บ.)<br><span style="color:#475569;font-size:0.8rem;">มิเตอร์เดิม ${b.water.prev} ถึงใหม่ ${b.water.curr}</span></td>
                <td class="num" style="text-align:right;padding:10px 0;">${Number(b.water.total || 0).toLocaleString()}</td>
              </tr>
              <tr>
                <td style="padding:14px 0;font-weight:700;font-size:1.1rem;">ยอดรวมสุทธิ</td>
                <td class="num" style="text-align:right;padding:14px 0;font-weight:700;font-size:1.15rem;color:#1d4ed8;">${Number(b.total || 0).toLocaleString()} บาท</td>
              </tr>
            </tbody>
          </table>
          <div class="p-3" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;font-size:0.875rem;color:#0f172a;">
            <div style="font-weight:700;color:#1d4ed8;margin-bottom:4px;">ช่องทางโอนชำระเงิน</div>
            <div>ธนาคาร: ${escHtml(bank.bankName)} | ชื่อบัญชี: ${escHtml(bank.accName)}</div>
            <div class="num">เลขที่บัญชี: <strong>${escHtml(bank.accNo)}</strong> | แจ้งสลิปที่ Line: ${escHtml(bank.lineId)}</div>
          </div>
        </div>`;
    },

    printInvoice: (id) => {
      const b = data.bills.find((x) => x.id === id);
      if (!b) return;
      document.getElementById('invoiceModalTitle').textContent = `ใบแจ้งหนี้ห้อง ${b.roomId}`;
      document.getElementById('invoiceContent').innerHTML = app.generateInvoiceHTML(b);
      const dlBtn = document.getElementById('invoiceDownloadBtn');
      if (dlBtn) dlBtn.onclick = () => app.downloadSingleInvoice(id);
      global.bootstrap.Modal.getOrCreateInstance(document.getElementById('invoiceModal')).show();
    },

    downloadSingleInvoice: async (id) => {
      if (state.busyCapture) return;
      const bill = data.bills.find((x) => x.id === id);
      if (!bill) return;
      state.busyCapture = true;
      const dlBtn = document.getElementById('invoiceDownloadBtn');
      if (dlBtn) dlBtn.disabled = true;
      uiDialog.loading('กำลังสร้างรูปใบแจ้งหนี้...', `ห้อง ${escHtml(bill.roomId)}`);

      const captureArea = document.getElementById('capture-area');
      try {
        const h2c = await loadHtml2Canvas();
        captureArea.innerHTML = app.generateInvoiceHTML(bill);
        await new Promise((r) => setTimeout(r, 150));
        const canvas = await h2c(captureArea.querySelector('.page-break'), { scale: 2, backgroundColor: '#ffffff' });
        const link = document.createElement('a');
        link.href = canvas.toDataURL('image/jpeg', 0.92);
        link.download = `Invoice_${bill.roomId}_${bill.month}.jpg`;
        link.click();
        uiDialog.close();
        toast('ดาวน์โหลดสำเร็จ', `บันทึกรูปใบแจ้งหนี้ห้อง ${bill.roomId} เรียบร้อย`, 'success');
      } catch (err) {
        uiDialog.close();
        uiDialog.alert('สร้างภาพไม่สำเร็จ', err.message || 'เกิดข้อผิดพลาดในการสร้างรูปใบแจ้งหนี้', 'error');
      } finally {
        captureArea.innerHTML = '';
        state.busyCapture = false;
        if (dlBtn) dlBtn.disabled = false;
      }
    },

    downloadUnpaidAsImages: async () => {
      if (state.busyCapture) return;
      const unpaid = data.bills.filter((b) => b.status === 'unpaid')
        .sort((a, c) => a.roomId.localeCompare(c.roomId, undefined, { numeric: true, sensitivity: 'base' }));
      if (unpaid.length === 0) return uiDialog.alert('ไม่มีบิลค้างชำระ', 'ไม่มีรายการใบแจ้งหนี้ที่ค้างชำระในระบบ', 'info');

      const ok = await uiDialog.confirm('ดาวน์โหลดรูปบิลค้างชำระ', `สร้างและดาวน์โหลดรูปบิลค้างชำระทั้งหมด ${unpaid.length} ใบหรือไม่?`, 'เริ่มดาวน์โหลด', 'question', false);
      if (!ok) return;

      state.busyCapture = true;
      const btn = document.getElementById('downloadUnpaidBtn');
      if (btn) btn.disabled = true;
      const captureArea = document.getElementById('capture-area');
      let okCount = 0, failCount = 0;

      try {
        const h2c = await loadHtml2Canvas();
        for (let i = 0; i < unpaid.length; i++) {
          const bill = unpaid[i];
          uiDialog.loading('กำลังสร้างรูปใบแจ้งหนี้...', `ใบที่ ${i + 1} จาก ${unpaid.length} (ห้อง ${escHtml(bill.roomId)})`);
          captureArea.innerHTML = app.generateInvoiceHTML(bill);
          await new Promise((r) => setTimeout(r, 120));
          try {
            const canvas = await h2c(captureArea.querySelector('.page-break'), { scale: 2, backgroundColor: '#ffffff' });
            const link = document.createElement('a');
            link.href = canvas.toDataURL('image/jpeg', 0.92);
            link.download = `Invoice_${bill.roomId}_${bill.month}.jpg`;
            link.click();
            okCount++;
          } catch (_) {
            failCount++;
          }
        }
        uiDialog.close();
        toast(
          failCount ? 'ดาวน์โหลดเสร็จสิ้น (มีข้อผิดพลาดบางรายการ)' : 'ดาวน์โหลดครบทั้งหมดแล้ว',
          `สำเร็จ ${okCount} ใบ${failCount ? `, ไม่สำเร็จ ${failCount} ใบ` : ''}`,
          failCount ? 'warning' : 'success'
        );
      } catch (err) {
        uiDialog.close();
        uiDialog.alert('ดาวน์โหลดไม่สำเร็จ', err.message, 'error');
      } finally {
        captureArea.innerHTML = '';
        state.busyCapture = false;
        if (btn) btn.disabled = false;
      }
    },

    // --- SETTINGS (3 ARIA TABS + FULL VALIDATION) ---
    switchSettingsTab: (tab) => {
      state.settingsTab = tab;
      ['buildings', 'rates', 'system'].forEach((t) => {
        const active = t === tab;
        const btn = document.getElementById('stab-' + t);
        const panel = document.getElementById('spanel-' + t);
        if (btn) {
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-selected', String(active));
        }
        if (panel) panel.classList.toggle('d-none', !active);
      });
    },

    renderSettings: () => {
      app.switchSettingsTab(state.settingsTab || 'buildings');

      // Populate buildings table
      const bBody = document.getElementById('buildingListBody');
      bBody.innerHTML = data.buildings.length
        ? data.buildings.map((b) => {
            const count = data.rooms.filter((r) => r.building === b.name).length;
            return `
              <tr>
                <td class="fw-semibold">${escHtml(b.name)}</td>
                <td class="num">${escHtml(b.floors)}</td>
                <td class="num">${count}</td>
                <td class="text-end">
                  <div class="action-group">
                    <button type="button" class="btn btn-surface btn-sm" onclick="app.prepAddRoom('${escJs(b.name)}')">เพิ่มห้อง</button>
                    <button type="button" class="btn btn-surface btn-icon" onclick="app.delBuilding(${b.id})" aria-label="ลบอาคาร ${escHtml(b.name)}" title="ลบอาคาร">
                      <i class="fas fa-trash text-danger-ink" aria-hidden="true"></i>
                    </button>
                  </div>
                </td>
              </tr>`;
          }).join('')
        : '<tr><td colspan="4" class="text-center text-muted-token py-4">ยังไม่มีอาคาร เพิ่มอาคารแรกด้านบน</td></tr>';

      // Populate rooms table (FontAwesome arrows — zero emojis)
      const rBody = document.getElementById('roomSettingListBody');
      rBody.innerHTML = data.rooms.length
        ? data.rooms.map((r, i) => `
          <tr>
            <td class="fw-semibold">${escHtml(r.id)}</td>
            <td>${escHtml(r.building)}</td>
            <td class="num">ชั้น ${escHtml(r.floor)}</td>
            <td class="text-center">
              <div class="action-group">
                <button type="button" class="btn btn-surface btn-icon" ${i === 0 ? 'disabled' : ''} onclick="app.moveRoom('${escJs(r.id)}', -1)" aria-label="เลื่อนห้อง ${escHtml(r.id)} ขึ้น" title="เลื่อนขึ้น">
                  <i class="fas fa-arrow-up" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn btn-surface btn-icon" ${i === data.rooms.length - 1 ? 'disabled' : ''} onclick="app.moveRoom('${escJs(r.id)}', 1)" aria-label="เลื่อนห้อง ${escHtml(r.id)} ลง" title="เลื่อนลง">
                  <i class="fas fa-arrow-down" aria-hidden="true"></i>
                </button>
              </div>
            </td>
            <td class="text-end">
              <button type="button" class="btn btn-surface btn-icon" onclick="app.delRoom('${escJs(r.id)}')" aria-label="ลบห้อง ${escHtml(r.id)}" title="ลบห้อง">
                <i class="fas fa-trash text-danger-ink" aria-hidden="true"></i>
              </button>
            </td>
          </tr>`).join('')
        : '<tr><td colspan="5" class="text-center text-muted-token py-4">ยังไม่มีห้องพัก</td></tr>';

      const sel = document.getElementById('add-room-build');
      sel.innerHTML = data.buildings.length
        ? data.buildings.map((b) => `<option value="${escHtml(b.name)}">อาคาร ${escHtml(b.name)}</option>`).join('')
        : '<option value="">เพิ่มอาคารก่อน</option>';
      sel.disabled = data.buildings.length === 0;

      // Always re-populate config inputs on renderSettings (fixes stale values after sync/import)
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ''; };
      setVal('conf-elec', data.config.elecRate);
      setVal('conf-water', data.config.waterRate);
      setVal('conf-monthly-rent', data.config.monthlyRent);
      setVal('conf-daily-rate', data.config.dailyRate);
      setVal('conf-deposit', data.config.deposit);
      ['bankName', 'accName', 'accNo', 'lineId', 'secondaryRule', 'bankName2', 'accName2', 'accNo2', 'lineId2'].forEach((k) => {
        setVal('conf-' + k, data.config[k] || '');
      });

      global.cloud.updateBadge(global.cloud.isActive());
    },

    addBuilding: (e) => {
      e.preventDefault();
      const nameEl = document.getElementById('set-build-name');
      const floorsEl = document.getElementById('set-build-floors');
      const name = (nameEl.value || '').trim();
      const floors = parseInt(floorsEl.value, 10);
      setFieldError('addBuilding', '');

      if (!name || !Number.isFinite(floors) || floors < 1 || floors > 100) {
        setFieldError('addBuilding', 'กรุณาระบุชื่ออาคาร และจำนวนชั้นระหว่าง 1–100');
        return;
      }
      if (data.buildings.some((b) => b.name.toLowerCase() === name.toLowerCase())) {
        setFieldError('addBuilding', `มีอาคารชื่อ "${name}" อยู่ในระบบแล้ว`);
        return;
      }

      data.buildings.push({ id: Date.now(), name, floors });
      db.save('buildings', data.buildings);
      nameEl.value = '';
      floorsEl.value = '';
      toast('เพิ่มอาคารสำเร็จ', `เพิ่มอาคาร ${name} เรียบร้อยแล้ว`, 'success');
      app.renderSettings();
    },

    delBuilding: async (id) => {
      const b = data.buildings.find((x) => x.id === id);
      if (!b) return;
      const ok = await uiDialog.confirm('ลบอาคาร?', `ยืนยันลบอาคาร ${b.name} และห้องพักทั้งหมดในอาคารนี้หรือไม่?`, 'ลบอาคาร', 'warning', true);
      if (!ok) return;
      const removed = data.rooms.filter((r) => r.building === b.name);
      data.rooms = data.rooms.filter((r) => r.building !== b.name);
      data.buildings = data.buildings.filter((x) => x.id !== id);
      db.save('buildings', data.buildings);
      db.save('rooms', data.rooms);
      global.cloud.deleteDoc('buildings', id);
      removed.forEach((r) => global.cloud.deleteDoc('rooms', r.id));
      toast('ลบอาคารแล้ว', `ลบอาคาร ${b.name} เรียบร้อย`, 'info');
      app.renderSettings();
    },

    addSingleRoom: (e) => {
      e.preventDefault();
      const bName = document.getElementById('add-room-build').value;
      const floorVal = parseInt(document.getElementById('add-room-floor').value, 10);
      const roomNo = (document.getElementById('add-room-no').value || '').trim();
      setFieldError('addRoom', '');

      const building = data.buildings.find((b) => b.name === bName);
      if (!building) { setFieldError('addRoom', 'กรุณาเพิ่มอาคารก่อนสร้างห้องพัก'); return; }
      if (!Number.isFinite(floorVal) || floorVal < 1 || floorVal > building.floors) {
        setFieldError('addRoom', `ชั้นต้องอยู่ระหว่าง 1 ถึง ${building.floors}`);
        return;
      }
      if (!roomNo) { setFieldError('addRoom', 'กรุณาระบุเลขห้อง'); return; }

      const rid = `${bName}${roomNo}`;
      if (data.rooms.some((r) => r.id === rid)) {
        setFieldError('addRoom', `มีห้อง ${rid} อยู่ในระบบแล้ว`);
        return;
      }

      data.rooms.push({ id: rid, building: bName, floor: floorVal, status: 'available' });
      db.save('rooms', data.rooms);
      document.getElementById('add-room-no').value = '';
      toast('เพิ่มห้องพักสำเร็จ', `เพิ่มห้อง ${rid} (ชั้น ${floorVal}) แล้ว`, 'success');
      app.renderSettings();
    },

    prepAddRoom: (bName) => {
      document.getElementById('add-room-build').value = bName;
      const floorEl = document.getElementById('add-room-floor');
      if (floorEl && !floorEl.value) {
        floorEl.value = '1';
        floorEl.focus();
      } else {
        document.getElementById('add-room-no')?.focus();
      }
    },

    delRoom: async (rid) => {
      const ok = await uiDialog.confirm('ลบห้องพัก?', `ยืนยันลบห้อง ${rid} หรือไม่?`, 'ลบห้อง', 'warning', true);
      if (!ok) return;
      data.rooms = data.rooms.filter((r) => r.id !== rid);
      db.save('rooms', data.rooms);
      global.cloud.deleteDoc('rooms', rid);
      toast('ลบห้องสำเร็จ', `ลบห้อง ${rid} แล้ว`, 'info');
      app.renderSettings();
    },

    moveRoom: (id, dir) => {
      const idx = data.rooms.findIndex((r) => r.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= data.rooms.length) return;
      [data.rooms[idx], data.rooms[target]] = [data.rooms[target], data.rooms[idx]];
      db.save('rooms', data.rooms);
      app.renderSettings();
    },

    saveConfig: (e) => {
      e.preventDefault();
      setFieldError('configForm', '');
      const nums = {
        elecRate: parseFloat(document.getElementById('conf-elec').value),
        waterRate: parseFloat(document.getElementById('conf-water').value),
        monthlyRent: parseFloat(document.getElementById('conf-monthly-rent').value),
        dailyRate: parseFloat(document.getElementById('conf-daily-rate').value),
        deposit: parseFloat(document.getElementById('conf-deposit').value)
      };

      for (const key of Object.keys(nums)) {
        if (!Number.isFinite(nums[key]) || nums[key] < 0) {
          setFieldError('configForm', 'อัตราค่าไฟ ค่าน้ำ ค่าเช่า และเงินประกันต้องเป็นตัวเลขที่ไม่ติดลบ (อนุญาตให้ใส่ 0 ได้)');
          return;
        }
      }

      Object.assign(data.config, nums);
      ['bankName', 'accName', 'accNo', 'lineId', 'secondaryRule', 'bankName2', 'accName2', 'accNo2', 'lineId2'].forEach((k) => {
        data.config[k] = (document.getElementById('conf-' + k)?.value || '').trim();
      });

      db.save('config', data.config);
      toast('บันทึกการตั้งค่าแล้ว', 'อัปเดตอัตราค่าบริการและบัญชีรับโอนเงินเรียบร้อย', 'success');
    },

    clearAllData: async () => {
      const ok = await uiDialog.confirm(
        'ล้างข้อมูลระบบทั้งหมดบนเครื่องนี้?',
        'ข้อมูลอาคาร ห้องพัก ผู้เช่า สัญญา และบิลในเบราว์เซอร์เครื่องนี้จะถูกลบทั้งหมดและไม่สามารถกู้คืนได้',
        'ยืนยันล้างข้อมูล',
        'warning',
        true
      );
      if (!ok) return;
      localStorage.clear();
      location.reload();
    },

    downloadBackup: () => {
      const backup = {
        buildings: data.buildings,
        rooms: data.rooms,
        customers: data.customers,
        bookings: data.bookings,
        bills: data.bills,
        config: data.config
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `chumchuen_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('สำรองข้อมูลสำเร็จ', 'ดาวน์โหลดไฟล์สำรอง JSON เรียบร้อยแล้ว', 'success');
    },

    importBackup: async (input) => {
      const file = input && input.files ? input.files[0] : null;
      if (!file) return;
      const confirmed = await uiDialog.confirm(
        'นำเข้าไฟล์สำรองข้อมูล?',
        `ข้อมูลจากไฟล์ "${file.name}" จะแทนที่ข้อมูลปัจจุบันในเครื่องนี้ ต้องการดำเนินการต่อหรือไม่?`,
        'ยืนยันนำเข้า',
        'warning',
        true
      );
      if (!confirmed) {
        input.value = '';
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => {
        input.value = '';
        uiDialog.alert('อ่านไฟล์ไม่สำเร็จ', 'ไม่สามารถอ่านไฟล์ที่เลือกได้ กรุณาลองใหม่', 'error');
      };
      reader.onload = async (e) => {
        input.value = '';
        try {
          const json = JSON.parse(e.target.result);
          if (!Array.isArray(json.rooms) || !Array.isArray(json.customers)) {
            throw new Error('โครงสร้างไฟล์ไม่ถูกต้อง (ต้องมีรายการ rooms และ customers)');
          }
          data.buildings = Array.isArray(json.buildings) ? json.buildings : [];
          data.rooms = json.rooms;
          data.customers = json.customers;
          data.bookings = Array.isArray(json.bookings) ? json.bookings : [];
          data.bills = Array.isArray(json.bills) ? json.bills : [];
          data.config = Object.assign({}, DEFAULT_CONFIG, json.config || {});
          ['buildings', 'rooms', 'customers', 'bookings', 'bills', 'config'].forEach((k) => db.save(k, data[k]));
          await uiDialog.alert('กู้คืนข้อมูลสำเร็จ', `นำเข้าข้อมูลห้องพัก ${data.rooms.length} ห้อง และผู้เช่า ${data.customers.length} รายเรียบร้อย`, 'success');
          app.renderCurrentView();
        } catch (err) {
          uiDialog.alert('ไฟล์สำรองไม่ถูกต้อง', 'ตรวจสอบว่าเป็นไฟล์ JSON ที่ส่งออกจากระบบ (' + err.message + ')', 'error');
        }
      };
      reader.readAsText(file);
    }
  };

  global.app = app;
  document.addEventListener('DOMContentLoaded', app.init);
})(window);

# DESIGN.md — Chumchuen Homey Design System

## 1. Product Mode & Visual Direction
- **Product:** Chumchuen Homey — ระบบบริหารจัดการหอพักสำหรับผู้ประกอบการ และพอร์ทัลตรวจสอบห้องว่าง/ยอดชำระสำหรับผู้เช่าระยะสั้นและระยะยาว
- **Primary Surface Mode:** `Operate` (ความชัดเจน สแกนข้อมูลได้เร็ว ตัวเลขตรงหลัก ทำงานจบไวทั้งเดสก์ท็อปและมือถือ)
- **Surface Philosophy (60-30-10):**
  - **60% Canvas:** พื้นหลังโทนสเลตสะอาด (Light `#f8fafc`, Dark `#0b1120`) ไม่ใช้ `background-attachment: fixed`
  - **30% Surfaces:** การ์ดพื้นผิวชั้นเดียวพร้อมเส้นขอบคม (`1px solid var(--border-subtle)`) ห้ามซ้อน `.card` ใน `.card` และไม่ใช้เอฟเฟกต์เบลอหนักบนการ์ดทั่วไป (สงวนเงาสำหรับ Modal, Toast และ Mobile Drawer)
  - **10% Accents:** ใช้สีสื่อความหมายที่ผ่านเกณฑ์ WCAG AA (`>= 4.5:1`) ทุกสถานะ

## 2. Color Tokens (WCAG AA Compliant)

| Role | Light Value | Dark Value | Minimum Contrast |
|---|---|---|---|
| Canvas (`--bg-canvas`) | `#f8fafc` | `#0b1120` | Base |
| Surface Card (`--surface-card`) | `#ffffff` | `#111827` | Base |
| Surface Inset (`--surface-inset`) | `#f1f5f9` | `#1e293b` | Base |
| Border Subtle (`--border-subtle`) | `#e2e8f0` | `rgba(148, 163, 184, 0.18)` | — |
| Text Primary (`--text-primary`) | `#0f172a` | `#f8fafc` | >= 17.0:1 |
| Text Secondary (`--text-secondary`) | `#475569` | `#cbd5e1` | >= 7.5:1 |
| Text Muted (`--text-muted`) | `#526071` | `#94a3b8` | >= 5.1:1 |
| Primary Fill (`--accent-primary`) | `#1d4ed8` (white text) | `#1d4ed8` (white text) | 6.70:1 |
| Primary Ink (`--accent-primary-ink`) | `#1d4ed8` | `#60a5fa` | >= 6.7:1 |
| Success Fill (`--accent-success`) | `#047857` (white text) | `#047857` (white text) | 5.48:1 |
| Warning Fill (`--accent-warning`) | `#f59e0b` (`#0f172a` ink) | `#f59e0b` (`#0f172a` ink) | 8.60:1 |
| Danger Fill (`--accent-danger`) | `#dc2626` (white text) | `#dc2626` (white text) | 4.83:1 |
| Maintenance (`--accent-maintenance`) | `#475569` (white text) | `#475569` (white text) | 7.58:1 |
| Water / Info Ink (`--accent-info-ink`) | `#0369a1` | `#38bdf8` | >= 5.9:1 |

- **Bootstrap 5.3 Synchronization:** ต้องตั้ง `document.documentElement.setAttribute('data-bs-theme', 'dark' | 'light')` ควบคู่ `body.dark-mode` และกำหนด `--bs-table-bg: transparent` เสมอ

## 3. Typography (`Prompt` — Thai-First)
- **Font Family:** `'Prompt', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
- **Type Scale:**
  - `--text-xs`: `0.75rem` (12px — ขนาดต่ำสุดสำหรับภาษาไทย ห้ามเล็กกว่านี้)
  - `--text-sm`: `0.875rem` (14px)
  - `--text-base`: `1rem` (16px)
  - `--text-lg`: `1.125rem` (18px)
  - `--text-xl`: `1.25rem` (20px)
  - `--text-2xl`: `1.5rem` (24px)
  - `--text-3xl`: `1.875rem` (30px)
- **Line Height & Tracking:** Body `1.65`, Headings `1.38`, `letter-spacing: 0` (ไม่ติดลบและไม่ใช้ `text-transform: uppercase` กับหัวตารางภาษาไทย)
- **Heading Hierarchy:** ทุกหน้ามี `<h1>` เพียง 1 จุด ตามด้วย `<h2>` และ `<h3>` ห้ามข้ามระดับ
- **Numerals:** ใช้ `.num` (`font-variant-numeric: tabular-nums`) กับยอดเงิน มิเตอร์ อัตราเข้าพัก และตัวเลขในใบแจ้งหนี้ทั้งหมด

## 4. Spacing, Radii & Z-Index
- **Spacing Scale (4px base):** `4px`, `8px`, `12px`, `16px`, `20px`, `24px`, `32px`
- **Border Radius Scale:**
  - `--radius-sm`: `8px` (ปุ่มเล็ก ช่องค้นหาขนาดกะทัดรัด โค้ด)
  - `--radius-md`: `12px` (ช่องกรอกข้อมูล ปุ่มทั่วไป การ์ดห้องพัก การ์ดย่อย)
  - `--radius-lg`: `16px` (การ์ดหลัก ตาราง Modal Toast)
  - `--radius-pill`: `9999px` (Badge สถานะ และตัวกรองขนาดเล็ก)
- **Z-Index Scale:**
  - `--z-sticky`: `20`
  - `--z-bottom-nav`: `1030`
  - `--z-backdrop`: `1045`
  - `--z-sidebar`: `1050`
  - `--z-modal`: `1055`
  - `--z-toast`: `1090`

## 5. Component & Accessibility Contracts
- **Interactive Controls:** ใช้ `<button type="button">` หรือ `<a href="#...">` เท่านั้น ห้ามใช้ `<div>`/`<span>` แทนปุ่มโดยไม่มีความสามารถรับคีย์บอร์ด
- **Touch Targets:** ขั้นต่ำ `44x44px` สำหรับปุ่ม ลิงก์ และตัวกรองบนจอสัมผัส (`@media (pointer: coarse), (max-width: 992px)`) ปุ่มไอคอนใช้คลาส `.btn-icon` ขนาดสี่เหลี่ยมจัตุรัส
- **Forms:** ครอบด้วย `<form>` รองรับปุ่ม `Enter`, ใช้ `<label class="form-label" for="...">` ด้านบนทุกช่อง, แสดงข้อความผิดพลาดแบบ inline ใต้ช่องที่เกี่ยวข้อง พร้อมเชื่อม `aria-describedby`
- **Focus & Motion:** แสดง `:focus-visible` ชัดเจน (`3px solid var(--focus-ring)`), ปิด animation เมื่อผู้ใช้เปิด `@media (prefers-reduced-motion: reduce)`
- **Icons:** ใช้ชุด FontAwesome 6 เพียงระบบเดียว ไม่ใช้อิโมจิแทนไอคอนใน UI
- **Dialogs:** SweetAlert2 ทุกจุดต้องเรียกผ่าน `uiDialog` เพื่อใช้ธีมสว่าง/มืดและสไตล์ปุ่มเดียวกันทั้งระบบ

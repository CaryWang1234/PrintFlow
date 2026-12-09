﻿/**
 * XplorePrint - Main Application JavaScript
 * FRC Team 11019 Xplore
 * 3D Printer Management Software
 */

const socket = io();

// Global fetch wrapper to handle 401 authentication errors
const _origFetch = window.fetch;
window.fetch = async function(...args) {
    const resp = await _origFetch.apply(this, args);
    if (resp.status === 401 && !args[0].includes('/api/auth/')) {
        window.location.href = '/login';
        return resp;
    }
    return resp;
};

class PrinterApp {
    constructor() {
        this.printers = [];
        this.queue = [];
        this.filaments = [];
        this._filamentPresets = [];
        this._messages = [];
        this._compDetailData = null;
        this._compDetailId = null;
        this.currentView = 'dashboard';
        this._loadingHidden = false;
        this.init();
    }

    init() {
        this._inspectHistory = [];
        this._inspectTab = 'snapshot';
        this._g3dSearchTimer = null;
        this.checkAuth();
        this.loadTheme();
        this.loadSettings();
        this.bindNavigation();
        this.bindSocket();
        this.loadPrinters();
        this.loadMessages();
        this._bindInspectUpload();
        this._bindKeyboardShortcuts();
        setInterval(() => this.loadStats(), 5000);
        setInterval(() => this.refreshAMSData(), 10000);
        setInterval(() => this.loadMessages(), 15000);
        setTimeout(() => this.hideLoadingScreen(), 8000);
    }

    _toggleSidebar() {
        // Legacy: no longer used on mobile (replaced by top dropdown)
    }

    _closeSidebarMobile() {
        // Sync mobile dropdown with current view
        const select = document.getElementById('mobileNavSelect');
        if (select && select.value !== this.currentView) {
            select.value = this.currentView;
        }
    }

    _onMobileNavChange(view) {
        if (view && view !== this.currentView) {
            this._navigateTo(view);
        }
    }

    _navigateTo(view) {
        this.switchView(view);
        document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
        const nav = document.querySelector(`.nav-item[data-view="${view}"]`);
        if (nav) nav.classList.add('active');
        // Close sidebar on mobile after navigation
        this._closeSidebarMobile();
    }

    _bindKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            // Ignore if user is typing in an input/textarea/select
            const tag = e.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

            const ctrl = e.ctrlKey || e.metaKey;
            const isMod = ctrl || e.altKey;

            // ── Navigation shortcuts ──
            // Ctrl+1 / Alt+D → Dashboard
            if ((ctrl && e.key === '1') || (e.altKey && (e.key === 'd' || e.key === 'D'))) {
                e.preventDefault(); this._navigateTo('dashboard'); return;
            }
            // Ctrl+2 / Alt+Q → Queue
            if ((ctrl && e.key === '2') || (e.altKey && (e.key === 'q' || e.key === 'Q'))) {
                e.preventDefault(); this._navigateTo('queue'); return;
            }
            // Ctrl+3 / Alt+F → File Manager
            if ((ctrl && e.key === '3') || (e.altKey && (e.key === 'f' || e.key === 'F'))) {
                e.preventDefault(); this._navigateTo('fileManager'); return;
            }
            // Ctrl+4 / Alt+O → Operations
            if ((ctrl && e.key === '4') || (e.altKey && (e.key === 'o' || e.key === 'O'))) {
                e.preventDefault(); this._navigateTo('operations'); return;
            }
            // Ctrl+5 / Alt+H → History
            if ((ctrl && e.key === '5') || (e.altKey && (e.key === 'h' || e.key === 'H'))) {
                e.preventDefault(); this._navigateTo('history'); return;
            }

            // ── Printer operation shortcuts ──
            // Space: toggle pause/resume on first printing/paused printer (dashboard only)
            if (e.key === ' ' && !isMod && this.currentView === 'dashboard') {
                e.preventDefault();
                const target = this.printers.find(p => p.status === 'printing' || p.status === 'paused');
                if (target) {
                    const cmd = target.status === 'printing' ? 'pause' : 'resume';
                    this.sendCommand(target.id, cmd);
                }
                return;
            }
            // Ctrl+Shift+C: connect/disconnect all printers
            if (ctrl && e.shiftKey && (e.key === 'c' || e.key === 'C')) {
                e.preventDefault(); this.connectAll(); return;
            }
            // Ctrl+Shift+A: open add printer dialog
            if (ctrl && e.shiftKey && (e.key === 'a' || e.key === 'A')) {
                e.preventDefault(); showAddPrinterModal(); return;
            }

            // ── Queue management shortcuts ──
            // Ctrl+N: add new task to queue
            if (ctrl && (e.key === 'n' || e.key === 'N') && !e.shiftKey) {
                e.preventDefault(); showQueueModal(); return;
            }

            // ── Global shortcuts ──
            // Ctrl+K: go to dashboard (legacy)
            if (ctrl && e.key === 'k') {
                e.preventDefault(); this._navigateTo('dashboard'); return;
            }
            // Ctrl+,: open settings
            if (ctrl && e.key === ',') {
                e.preventDefault(); this._navigateTo('settings'); return;
            }
            // Ctrl+/: show shortcuts help (same as ?)
            if (ctrl && e.key === '/') {
                e.preventDefault(); this._showShortcutsHelp(); return;
            }
            // F5: refresh data (prevent browser reload)
            if (e.key === 'F5') {
                e.preventDefault(); this.loadStats(); return;
            }

            // Escape: close any open modal/dialog
            if (e.key === 'Escape') {
                // Close confirm dialog
                const confirmOverlay = document.getElementById('confirmDialogOverlay');
                if (confirmOverlay) {
                    confirmOverlay.classList.remove('active');
                    setTimeout(() => confirmOverlay.remove(), 200);
                    return;
                }
                // Close any active modal overlay
                const modalOverlay = document.querySelector('.modal-overlay.active');
                if (modalOverlay) {
                    modalOverlay.classList.remove('active');
                    return;
                }
                // Close AMS color picker if open
                const amsPicker = document.getElementById('amsColorPickerOverlay');
                if (amsPicker) {
                    amsPicker.remove();
                    return;
                }
            }

            // ?: show keyboard shortcuts help
            if (e.key === '?' || (e.shiftKey && e.key === '/')) {
                e.preventDefault();
                this._showShortcutsHelp();
            }
        });
    }

    _showShortcutsHelp() {
        const existing = document.getElementById('shortcutsHelpPopup');
        if (existing) { existing.remove(); return; }

        const sections = [
            { title: t('shortcuts.section_nav'), items: [
                { keys: 'Ctrl+1 / Alt+D', desc: t('shortcuts.nav_dashboard') },
                { keys: 'Ctrl+2 / Alt+Q', desc: t('shortcuts.nav_queue') },
                { keys: 'Ctrl+3 / Alt+F', desc: t('shortcuts.nav_file_manager') },
                { keys: 'Ctrl+4 / Alt+O', desc: t('shortcuts.nav_operations') },
                { keys: 'Ctrl+5 / Alt+H', desc: t('shortcuts.nav_history') },
            ]},
            { title: t('shortcuts.section_printer'), items: [
                { keys: 'Space', desc: t('shortcuts.toggle_pause') },
                { keys: 'Ctrl+Shift+C', desc: t('shortcuts.connect_all') },
                { keys: 'Ctrl+Shift+A', desc: t('shortcuts.add_printer') },
            ]},
            { title: t('shortcuts.section_queue'), items: [
                { keys: 'Ctrl+N', desc: t('shortcuts.add_task') },
            ]},
            { title: t('shortcuts.section_global'), items: [
                { keys: 'Ctrl+K', desc: t('shortcuts.search') },
                { keys: 'Ctrl+,', desc: t('shortcuts.settings') },
                { keys: 'Ctrl+/ / ?', desc: t('shortcuts.help') },
                { keys: 'F5', desc: t('shortcuts.refresh') },
                { keys: 'Esc', desc: t('shortcuts.close') },
            ]},
        ];

        const kbdStyle = 'background:var(--bg-card);border:1px solid var(--border-color);border-radius:4px;padding:2px 6px;font-size:11px;font-family:monospace;color:var(--text-primary);white-space:nowrap;';
        const rowStyle = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;gap:8px;';
        const sectionTitleStyle = 'font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;margin:8px 0 4px;padding-top:4px;border-top:1px solid var(--border-color);';

        let bodyHTML = '';
        sections.forEach((sec, si) => {
            if (si > 0) bodyHTML += `<div style="${sectionTitleStyle}">${sec.title}</div>`;
            else bodyHTML += `<div style="font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px;">${sec.title}</div>`;
            sec.items.forEach(s => {
                bodyHTML += `<div style="${rowStyle}"><kbd style="${kbdStyle}">${s.keys}</kbd><span style="font-size:11px;color:var(--text-muted);text-align:right;">${s.desc}</span></div>`;
            });
        });

        const html = `
            <div style="position:fixed;bottom:20px;right:20px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:var(--radius-lg);padding:14px 18px;box-shadow:var(--shadow-lg);z-index:300;width:300px;max-height:80vh;overflow-y:auto;">
                <div style="font-weight:700;margin-bottom:8px;color:var(--text-primary);font-size:13px;">${t('shortcuts.title')}</div>
                ${bodyHTML}
            </div>
        `;

        const div = document.createElement('div');
        div.id = 'shortcutsHelpPopup';
        div.innerHTML = html;
        document.body.appendChild(div);
        const timer = setTimeout(() => {
            div.style.opacity = '0';
            div.style.transition = 'opacity 0.3s';
            setTimeout(() => div.remove(), 300);
        }, 8000);
        div.addEventListener('click', () => { clearTimeout(timer); div.remove(); });
    }

    checkAuth() {
        fetch('/api/auth/status')
            .then(r => r.json())
            .then(data => {
                if (data.wan_mode && !data.authenticated) {
                    window.location.href = '/login';
                } else if (data.wan_mode) {
                    const btn = document.getElementById('logoutBtn');
                    if (btn) btn.style.display = 'block';
                }
            })
            .catch(() => {});
    }

    logout() {
        fetch('/api/auth/logout', { method: 'POST' })
            .then(() => { window.location.href = '/login'; })
            .catch(() => { window.location.href = '/login'; });
    }

    hideLoadingScreen() {
        if (this._loadingHidden) return;
        this._loadingHidden = true;
        const el = document.getElementById('loadingScreen');
        if (el) {
            el.classList.add('hidden');
            setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 500);
        }
    }

    bindNavigation() {
        document.querySelectorAll('.nav-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                const view = item.dataset.view;
                this.switchView(view);
                document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
                item.classList.add('active');
                this._closeSidebarMobile();
                // Update top bar title
                this._updateTopBarTitle(item);
            });
        });
        // Initialize nav rail state from localStorage
        this._initNavRail();
        // Set tooltips for collapsed nav
        this._updateNavTooltips();
    }

    _initNavRail() {
        const navRail = document.getElementById('navRail');
        if (!navRail) return;
        const expanded = localStorage.getItem('xploreprint_nav_expanded');
        if (expanded === 'true') {
            navRail.classList.add('expanded');
        }
    }

    _toggleNavRail() {
        const navRail = document.getElementById('navRail');
        if (!navRail) return;
        navRail.classList.toggle('expanded');
        const isExpanded = navRail.classList.contains('expanded');
        localStorage.setItem('xploreprint_nav_expanded', isExpanded);
        this._updateNavTooltips();
    }

    _updateNavTooltips() {
        const navRail = document.getElementById('navRail');
        if (!navRail) return;
        const isExpanded = navRail.classList.contains('expanded');
        document.querySelectorAll('.nav-item').forEach(item => {
            if (!isExpanded) {
                const label = item.querySelector('.nav-label');
                if (label) {
                    item.setAttribute('data-tooltip', label.textContent);
                }
            } else {
                item.removeAttribute('data-tooltip');
            }
        });
    }

    _updateTopBarTitle(navItem) {
        const topBarTitle = document.getElementById('topBarTitle');
        if (!topBarTitle || !navItem) return;
        const label = navItem.querySelector('.nav-label');
        if (label) {
            topBarTitle.textContent = label.textContent;
            topBarTitle.setAttribute('data-i18n', label.getAttribute('data-i18n'));
        }
    }

    _updateTopBarStatus(connected) {
        const dot = document.getElementById('topBarStatusDot');
        const text = document.getElementById('topBarStatusText');
        if (dot && text) {
            if (connected) {
                dot.style.background = 'var(--green)';
                dot.style.boxShadow = '0 0 6px var(--green)';
                text.textContent = t('status.online');
                text.setAttribute('data-i18n', 'status.online');
                text.style.color = 'var(--green)';
            } else {
                dot.style.background = 'var(--red)';
                dot.style.boxShadow = '0 0 6px var(--red)';
                text.textContent = t('status.offline');
                text.setAttribute('data-i18n', 'status.offline');
                text.style.color = 'var(--red)';
            }
        }
        // Update lang button
        const langBtn = document.getElementById('topBarLang');
        if (langBtn) {
            langBtn.textContent = _lang === 'zh' ? '中' : 'EN';
        }
    }

    switchView(view) {
        this.currentView = view;
        document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
        const targetView = document.getElementById(view + 'View');
        if (targetView) {
            targetView.classList.add('active');
        }
        if (view === 'printers') {
            this.renderPrinterList();
        } else if (view === 'queue') {
            this.loadWeightsToUI();
            this.loadQueue();
        } else if (view === 'filaments') {
            this.loadFilaments();
        } else if (view === 'history') {
            this.loadHistory();
        } else if (view === 'partsLibrary') {
            this.loadPartsLibrary();
        } else if (view === 'partsBoard') {
            this.loadPartsBoard();
        } else if (view === 'competitions') {
            this.closeCompDetail();
            this.loadCompetitions();
        } else if (view === 'operations') {
            this.renderOperations();
        } else if (view === 'fileManager') {
            this.renderFileManager();
        } else if (view === 'competition') {
            this.refreshDrives();
            this.loadCompFiles();
            this.loadChecklist();
        } else if (view === 'settings') {
            this.loadExportPathSetting();
            this.loadTeamInfo();
            this.loadTBAConfigUI();
        } else if (view === 'toolbox') {
            this.renderToolbox();
        } else if (view === 'kb') {
            this.renderKnowledgeBase();
        } else if (view === 'g3d') {
            this.loadG3DProjects();
        } else if (view === 'hmsLibrary') {
            this.loadHmsLibrary();
        }
    }

    bindSocket() {
        socket.on('connect', () => {
            this.updateServerStatus(true);
        });

        socket.on('disconnect', () => {
            this.updateServerStatus(false);
        });

        socket.on('printer_update', (data) => {
            this.printers = data;
            this.renderDashboard();
            if (this.currentView === 'printers') {
                this.renderPrinterList();
            }
            this.loadStats();
            this.loadMessages();
        });
    }

    updateServerStatus(connected) {
        const dot = document.getElementById('serverStatus');
        const text = document.getElementById('serverStatusText');
        if (connected) {
            dot.style.background = 'var(--green)';
            dot.style.boxShadow = '0 0 6px var(--green)';
            text.textContent = _lang === 'zh' ? '服务运行中' : 'Server Running';
        } else {
            dot.style.background = 'var(--red)';
            dot.style.boxShadow = '0 0 6px var(--red)';
            text.textContent = _lang === 'zh' ? '服务已断开' : 'Server Disconnected';
        }
        // Also update top bar status
        this._updateTopBarStatus(connected);
    }

    async loadPrinters() {
        try {
            const res = await fetch('/api/printers');
            this.printers = await res.json();
            this.renderDashboard();
            this.updateDiagPrinterList();
            this.loadStats();
            this.hideLoadingScreen();
        } catch (e) {
            console.error('Failed to load printers:', e);
            this.hideLoadingScreen();
        }
    }

    async loadStats() {
        try {
            const res = await fetch('/api/stats');
            const stats = await res.json();
            document.getElementById('statTotal').textContent = stats.total;
            document.getElementById('statOnline').textContent = stats.online;
            document.getElementById('statPrinting').textContent = stats.printing;
            document.getElementById('statError').textContent = stats.error;
            // Update top bar printer indicator
            this._updateTopBarIndicators(stats);
            // Update ring chart with current metric
            this._lastStats = stats;
            this._updateRingChart();
            // Load usage overview
            this._loadUsageOverview();
        } catch (e) {
            console.error('Failed to load stats:', e);
        }
    }

    _updateTopBarIndicators(stats) {
        // Printer count
        const printerEl = document.getElementById('topBarPrinterCount');
        if (printerEl && stats) {
            printerEl.textContent = `${stats.online}/${stats.total}`;
            const container = document.getElementById('topBarPrinterStatus');
            if (container) {
                container.title = t('topbar.printers_tooltip', stats.online, stats.total);
                // Color based on status
                if (stats.error > 0) {
                    container.style.borderColor = 'rgba(239, 68, 68, 0.3)';
                    container.style.color = 'var(--red)';
                } else if (stats.online === stats.total) {
                    container.style.borderColor = 'rgba(34, 197, 94, 0.2)';
                    container.style.color = 'var(--green)';
                } else {
                    container.style.borderColor = '';
                    container.style.color = '';
                }
            }
        }
    }

    _updateTopBarQueue(count) {
        const el = document.getElementById('topBarQueueCount');
        if (el) {
            el.textContent = count;
        }
        const container = document.getElementById('topBarQueueStatus');
        if (container) {
            container.title = t('topbar.queue_tooltip', count);
        }
    }

    _updateTopBarAlerts(count) {
        const badge = document.getElementById('topBarAlertCount');
        const bell = document.getElementById('topBarAlertBell');
        if (badge) {
            if (count > 0) {
                badge.textContent = count;
                badge.style.display = '';
            } else {
                badge.style.display = 'none';
            }
        }
        if (bell) {
            bell.title = t('topbar.alerts_tooltip', count);
            if (count > 0) {
                bell.classList.add('has-alerts');
            } else {
                bell.classList.remove('has-alerts');
            }
        }
    }

    _updateRingChart() {
        const ring = document.getElementById('dashRingProgress');
        const valueEl = document.getElementById('dashRingValue');
        const labelEl = document.getElementById('dashRingLabel');
        if (!ring || !valueEl) return;

        const metric = localStorage.getItem('dashRingMetric') || 'online_rate';
        const circumference = 2 * Math.PI * 80;
        let percentage = 0;
        let displayValue = '0%';
        const stats = this._lastStats || {};

        switch (metric) {
            case 'online_rate': {
                percentage = stats.total > 0 ? (stats.online / stats.total) * 100 : 0;
                displayValue = Math.round(percentage) + '%';
                if (labelEl) labelEl.textContent = t('dash.ring_online');
                break;
            }
            case 'completion_rate': {
                const total = (stats.total_completed || 0) + (stats.total_failed || 0);
                percentage = total > 0 ? (stats.total_completed / total) * 100 : 0;
                displayValue = Math.round(percentage) + '%';
                if (labelEl) labelEl.textContent = t('dash.ring_completion');
                break;
            }
            case 'queue_progress': {
                const pending = this._queuePending || 0;
                const total = pending + (stats.total_completed_today || 0);
                percentage = total > 0 ? (stats.total_completed_today / total) * 100 : 100;
                displayValue = Math.round(percentage) + '%';
                if (labelEl) labelEl.textContent = t('dash.ring_queue_progress');
                break;
            }
            case 'filament_health': {
                const alerts = this._lowStockCount || 0;
                const totalFilaments = (this._filaments || []).length;
                percentage = totalFilaments > 0 ? ((totalFilaments - alerts) / totalFilaments) * 100 : 100;
                displayValue = Math.round(percentage) + '%';
                if (labelEl) labelEl.textContent = t('dash.ring_filament_health');
                break;
            }
        }

        const offset = circumference - (percentage / 100) * circumference;
        ring.style.strokeDashoffset = offset;
        valueEl.textContent = displayValue;
    }

    onRingMetricChange() {
        const sel = document.getElementById('settingRingMetric');
        if (!sel) return;
        localStorage.setItem('dashRingMetric', sel.value);
        this._updateRingChart();
    }

    async _loadUsageOverview() {
        try {
            // Load all history for total stats
            const [historyRes, queueRes, alertsRes, competitionsRes] = await Promise.all([
                fetch('/api/history?limit=500').then(r => r.json()),
                fetch('/api/queue').then(r => r.json()).catch(() => []),
                fetch('/api/filaments/alerts').then(r => r.json()).catch(() => []),
                fetch('/api/competitions').then(r => r.json()).catch(() => [])
            ]);

            const allHistory = historyRes || [];
            const completed = allHistory.filter(j => j.success === true).length;
            const failed = allHistory.filter(j => j.success === false).length;
            const totalJobs = completed + failed;
            const successRate = totalJobs > 0 ? Math.round((completed / totalJobs) * 100) : null;

            // Total filament used (all transactions with negative amount)
            let filamentUsed = 0;
            try {
                const txnRes = await fetch('/api/filaments/transactions?limit=500');
                const txns = await txnRes.json();
                (txns || []).forEach(tx => {
                    if (tx.amount < 0) filamentUsed += Math.abs(tx.amount);
                });
            } catch(e) { /* ignore */ }

            // Queue pending
            const queueArr = Array.isArray(queueRes) ? queueRes : [];
            this._queuePending = queueArr.length;

            // Low stock alerts
            this._lowStockCount = (alertsRes || []).length;
            this._recentHistory = allHistory;

            // Update top bar queue and alerts indicators
            this._updateTopBarQueue(this._queuePending);
            this._updateTopBarAlerts(this._lowStockCount);

            // Load filaments for ring metric
            try {
                const filRes = await fetch('/api/filaments');
                this._filaments = await filRes.json();
            } catch(e) { /* ignore */ }

            // Update Usage Overview card
            const el = (id) => document.getElementById(id);
            if (el('todayPrints')) el('todayPrints').textContent = allHistory.length;
            if (el('todayFilament')) el('todayFilament').textContent = Math.round(filamentUsed) + t('dash.grams_unit');
            if (el('todaySuccessRate')) el('todaySuccessRate').textContent = successRate !== null ? successRate + '%' : '--%';
            if (el('todayQueuePending')) el('todayQueuePending').textContent = queueArr.length;

            // Upcoming / in-progress event
            const today = new Date().toISOString().split('T')[0];
            const eventEl = document.getElementById('todayEvent');
            if (eventEl) {
                const comps = (competitionsRes || []).filter(c => c.start_date);
                // In-progress: start_date <= today <= end_date
                const inProgress = comps.filter(c => {
                    const end = c.end_date || c.start_date;
                    return c.start_date <= today && today <= end;
                });
                // Upcoming: start_date > today
                const upcoming = comps.filter(c => c.start_date > today)
                    .sort((a, b) => new Date(a.start_date) - new Date(b.start_date));
                if (inProgress.length > 0) {
                    const ev = inProgress[0];
                    eventEl.innerHTML = `
                        <div class="dash-event-info">
                            <span class="dash-event-name">${ev.name}</span>
                            <span class="dash-event-countdown" style="color:var(--green);font-weight:600;">🔥 ${t('dash.event_in_progress')}</span>
                        </div>
                    `;
                } else if (upcoming.length > 0) {
                    const ev = upcoming[0];
                    const daysUntil = Math.ceil((new Date(ev.start_date) - new Date(today)) / 86400000);
                    eventEl.innerHTML = `
                        <div class="dash-event-info">
                            <span class="dash-event-name">${ev.name}</span>
                            <span class="dash-event-countdown">${daysUntil} ${t('dash.days_until')}</span>
                        </div>
                    `;
                } else {
                    eventEl.innerHTML = `<span class="dash-no-activity">${t('dash.no_upcoming_event')}</span>`;
                }
            }

            // Update ring chart with new data
            this._updateRingChart();

            // Restore ring metric selector in settings page
            const sel = document.getElementById('settingRingMetric');
            if (sel) {
                const saved = localStorage.getItem('dashRingMetric') || 'online_rate';
                sel.value = saved;
            }
        } catch (e) {
            console.error('Failed to load usage overview:', e);
        }
    }

    async loadMessages() {
        try {
            const res = await fetch('/api/messages');
            this._messages = await res.json();
            this.renderMessageBar();
        } catch (e) {
            console.error('Failed to load messages:', e);
        }
    }

    renderMessageBar() {
        const bar = document.getElementById('messageBar');
        const textEl = document.getElementById('messageBarText');
        const countEl = document.getElementById('messageBarCount');
        if (!bar || !textEl || !countEl) return;

        if (!this._messages || this._messages.length === 0) {
            bar.style.display = 'none';
            return;
        }

        bar.style.display = 'block';
        // Determine highest severity
        const types = this._messages.map(m => m.type);
        let barLevel = 'info';
        if (types.includes('critical')) barLevel = 'critical';
        else if (types.includes('error')) barLevel = 'error';
        else if (types.includes('warning')) barLevel = 'warning';

        bar.className = 'message-bar message-bar-' + barLevel;

        // Show first message summary
        const first = this._messages[0];
        const typeLabel = t('messages.type_' + first.type);
        textEl.textContent = '[' + typeLabel + '] ' + first.title;

        if (this._messages.length > 1) {
            countEl.textContent = '+' + (this._messages.length - 1);
            countEl.style.display = 'inline-block';
        } else {
            countEl.style.display = 'none';
        }
    }

    renderMessagesModal() {
        const body = document.getElementById('messagesModalBody');
        if (!body) return;

        if (!this._messages || this._messages.length === 0) {
            body.innerHTML = `<div class="empty-state"><p>${t('messages.no_messages')}</p></div>`;
            return;
        }

        const typeIcons = {
            critical: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
            error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
            warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
            info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
            announcement: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>',
            reminder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'
        };

        body.innerHTML = this._messages.map(m => {
            const icon = typeIcons[m.type] || typeIcons.info;
            const typeLabel = t('messages.type_' + m.type);
            const timeStr = m.time ? new Date(m.time).toLocaleString() : '';
            return `
                <div class="message-item message-item-${m.type}">
                    <div class="message-item-icon">${icon}</div>
                    <div class="message-item-content">
                        <div class="message-item-header">
                            <span class="message-item-type">${typeLabel}</span>
                            ${timeStr ? `<span class="message-item-time">${timeStr}</span>` : ''}
                        </div>
                        <div class="message-item-title">${m.title}</div>
                        <div class="message-item-detail">${m.detail}</div>
                    </div>
                </div>
            `;
        }).join('');
    }

    renderDashboard() {
        const grid = document.getElementById('printerGrid');
        const emptyState = document.getElementById('emptyState');

        if (this.printers.length === 0) {
            if (emptyState) emptyState.style.display = 'flex';
            const existingCards = grid.querySelectorAll('.printer-card');
            existingCards.forEach(c => c.remove());
            return;
        }

        if (emptyState) emptyState.style.display = 'none';

        const existingCards = {};
        grid.querySelectorAll('.printer-card').forEach(c => {
            existingCards[c.dataset.printerId] = c;
        });

        this.printers.forEach(printer => {
            if (existingCards[printer.id]) {
                this.updatePrinterCard(existingCards[printer.id], printer);
                delete existingCards[printer.id];
            } else {
                const card = this.createPrinterCard(printer);
                grid.appendChild(card);
            }
        });

        Object.values(existingCards).forEach(c => c.remove());

        this.checkCVHealth();
        this._updateInspectPrinterSelect();
    }

    _updateInspectPrinterSelect() {
        const sel = document.getElementById('inspectPrinterSelect');
        if (!sel) return;
        const current = sel.value;
        sel.innerHTML = '<option value="">' + t('inspect.select_printer_placeholder') + '</option>';
        this.printers.forEach(p => {
            sel.innerHTML += `<option value="${p.id}">${p.name} (${p.status || 'offline'})</option>`;
        });
        if (current) sel.value = current;
        this.onInspectPrinterChange();
    }

    _bindInspectUpload() {
        const zone = document.getElementById('inspectUploadZone');
        const input = document.getElementById('inspectFileInput');
        if (!zone || !input) return;
        input.addEventListener('change', () => this.inspectPageUpload());
        zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.style.borderColor = 'var(--accent-blue)'; });
        zone.addEventListener('dragleave', () => { zone.style.borderColor = ''; });
        zone.addEventListener('drop', (e) => {
            e.preventDefault();
            zone.style.borderColor = '';
            if (e.dataTransfer.files.length) {
                input.files = e.dataTransfer.files;
            }
        });
    }

    createPrinterCard(printer) {
        const card = document.createElement('div');
        card.className = 'printer-card';
        card.classList.add('status-' + (printer.status || 'offline'));
        card.dataset.printerId = printer.id;
        card.dataset.prevStatus = printer.status || '';
        card.innerHTML = this.getPrinterCardHTML(printer);
        this.bindCardActions(card, printer);
        return card;
    }

    updatePrinterCard(card, printer) {
        const videoPanel = card.querySelector('.video-panel');
        const videoVisible = videoPanel && videoPanel.style.display !== 'none';
        // Detect status change for animation
        const oldStatus = card.dataset.prevStatus;
        const newStatus = printer.status;
        const statusChanged = oldStatus && oldStatus !== newStatus;
        card.dataset.prevStatus = newStatus;
        // Update status class for left stripe
        card.className = 'printer-card';
        card.classList.add('status-' + (newStatus || 'offline'));
        const temp = card.querySelector('.printer-card-content');
        if (temp) {
            temp.innerHTML = this.getPrinterCardInnerHTML(printer);
        }
        // Trigger pulse animation on status change
        if (statusChanged) {
            const badge = card.querySelector('.status-badge');
            if (badge) {
                badge.classList.add('status-changed');
                setTimeout(() => badge.classList.remove('status-changed'), 500);
            }
        }
        if (videoVisible) {
            const newPanel = card.querySelector('.video-panel');
            if (newPanel) newPanel.style.display = 'block';
        }
        this.bindCardActions(card, printer);
    }

    getPrinterCardHTML(printer) {
        return `<div class="printer-card-content">${this.getPrinterCardInnerHTML(printer)}</div>`;
    }

    getPrinterCardInnerHTML(printer) {
        const statusClass = printer.status;
        const statusText = this.getStatusText(printer.status);
        const progress = printer.print_progress || 0;
        const isError = printer.status === 'error';

        let amsHTML = '';
        if (printer.ams_units && printer.ams_units.length > 0) {
            const humidity = printer.ams_units[0].humidity || 0;
            const humidityColor = humidity >= 5 ? 'var(--danger)' : humidity >= 4 ? 'var(--warning)' : 'var(--accent-green)';
            const humidityLabel = humidity >= 5 ? t('dashboard.humid') : humidity >= 4 ? t('dashboard.moist') : t('dashboard.dry');
            const temp = printer.ams_units[0].temperature || 0;
            amsHTML = `
                <div class="ams-section">
                    <div class="ams-title">
                        ${t('dashboard.ams_filament', printer.ams_units.length)}
                        <span class="ams-humidity" style="color:${humidityColor};" title="${t('dashboard.ams_humidity_title')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:12px;height:12px;"><path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z"/></svg>
                            Lv.${humidity.toFixed(0)} ${humidityLabel}
                        </span>
                        <span class="ams-temp" title="${t('dashboard.ams_temp_title')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:12px;height:12px;"><path d="M14 14.76V3.5a2.5 2.5 0 00-5 0v11.26a4.5 4.5 0 105 0z"/></svg>
                            ${manager._formatTemp(temp)}
                        </span>
                        <button class="btn btn-sm btn-outline" onclick="manager.syncAmsToInventory('${printer.id}')" title="${t('dashboard.sync_inventory')}" style="font-size:10px;padding:2px 6px;margin-left:auto;">🔄 ${t('dashboard.sync_inventory')}</button>
                    </div>
                    <div class="ams-trays">
                        ${printer.ams_units.map((tray, idx) => {
                            const color = tray.color || '#CCCCCC';
                            const linkedBadge = tray.linked_filament_id ? '✅' : '';
                            const textColor = this._getContrastTextColor(color);
                            const brand = tray.tray_sub_brands || t('ams.no_brand');
                            const nozzleMin = tray.nozzle_temp_min || 0;
                            const nozzleMax = tray.nozzle_temp_max || 0;
                            const tempRangeStr = (nozzleMin > 0 && nozzleMax > 0) ? t('ams.temp_range', nozzleMin, nozzleMax) : '';
                            // Estimate remaining time for this tray
                            let estTimeStr = '';
                            const totalRemaining = printer.print_time_remaining || 0;
                            const trayRemaining = parseInt(tray.remaining) || 0;
                            if (totalRemaining > 0 && trayRemaining > 0) {
                                const estSeconds = Math.round(totalRemaining * (trayRemaining / 100));
                                estTimeStr = t('ams.est_time', this.formatTime(estSeconds));
                            }
                            return `
                                <div class="ams-tray ams-tray-clickable" style="background-color:${color};" data-printer-id="${printer.id}" data-tray-idx="${idx}" title="${tray.material} — ${t('ams.edit_color')}${tray.linked_filament_id ? ' - ' + t('dashboard.linked_inventory') : ''}">
                                    <span class="ams-tray-id" style="color:${textColor};">${tray.tray_id}${linkedBadge}</span>
                                    <div class="ams-tray-tooltip">
                                        <div class="tooltip-row">
                                            <div class="tooltip-swatch" style="background:${color};"></div>
                                            <div>
                                                <div class="material">${tray.material}</div>
                                                <div class="temp-range">${t('dashboard.remaining', tray.remaining)}</div>
                                            </div>
                                        </div>
                                        <div class="tooltip-detail">${t('ams.brand', brand)}</div>
                                        ${estTimeStr ? `<div class="tooltip-detail">${estTimeStr}</div>` : ''}
                                        ${tempRangeStr ? `<div class="tooltip-detail">${tempRangeStr}</div>` : ''}
                                        ${tray.linked_filament_id ? `<div class="linked-info">📦 ${t('dashboard.linked_inventory')}</div>` : ''}
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        }

        let progressHTML = '';
        if (printer.status === 'printing' || printer.status === 'paused' || printer.status === 'finishing') {
            const remaining = this.formatTime(printer.print_time_remaining);
            progressHTML = `
                <div class="progress-section">
                    <div class="progress-header">
                        <span>${this.escapeHtml(printer.current_file || t('toast.printing'))}</span>
                        <span>${progress}%</span>
                    </div>
                    <div class="progress-bar">
                        <div class="progress-bar-fill${isError ? ' error' : ''}" style="width:${progress}%;"></div>
                    </div>
                    ${remaining ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">${t('dashboard.remaining_time', remaining)}</div>` : ''}
                </div>
            `;
        }

        let errorHTML = '';
        if (printer.status === 'error' && printer.error_message) {
            const hmsCode = printer.hms_code || 0;
            const wikiUrl = hmsCode ? `https://wiki.bambulab.com/zh/hms/${hmsCode}` : '';
            const wikiHome = 'https://wiki.bambulab.com/zh/hms/home';
            errorHTML = `
                <div class="hms-error-box">
                    <div class="hms-error-header">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;flex-shrink:0;"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                        <span>${t('dashboard.hms_error')}</span>
                    </div>
                    <div class="hms-error-code">
                        <span class="hms-code-label">${t('dashboard.error_code')}</span>
                        <span class="hms-code-value">${hmsCode || 'N/A'}</span>
                    </div>
                    ${wikiUrl ? `<a href="${wikiUrl}" target="_blank" rel="noopener noreferrer" class="hms-lookup-link">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                        ${t('dashboard.view_error')}
                    </a>` : ''}
                    <a href="${wikiHome}" target="_blank" rel="noopener noreferrer" class="hms-lookup-link hms-home-link">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        ${t('dashboard.search_hms')}
                    </a>
                </div>
            `;
        }

        let actionsHTML = '';
        if (printer.status === 'offline') {
            actionsHTML = `<button class="btn btn-sm btn-primary" onclick="manager.connectPrinter('${printer.id}')">${t('dashboard.connect')}</button>`;
        } else if (printer.status === 'printing') {
            actionsHTML = `
                <button class="btn btn-sm btn-outline" onclick="manager.sendCommand('${printer.id}','pause')">${t('dashboard.pause')}</button>
                <button class="btn btn-sm btn-danger" onclick="manager.sendCommand('${printer.id}','stop')">${t('dashboard.stop')}</button>
            `;
        } else if (printer.status === 'paused') {
            actionsHTML = `
                <button class="btn btn-sm btn-success" onclick="manager.sendCommand('${printer.id}','resume')">${t('dashboard.resume')}</button>
                <button class="btn btn-sm btn-danger" onclick="manager.sendCommand('${printer.id}','stop')">${t('dashboard.stop')}</button>
            `;
        } else if (printer.status === 'online' || printer.status === 'idle') {
            actionsHTML = `
                <button class="btn btn-sm btn-outline" onclick="manager.disconnectPrinter('${printer.id}')">${t('dashboard.disconnect')}</button>
            `;
        } else if (printer.status === 'error') {
            actionsHTML = `
                <button class="btn btn-sm btn-outline" onclick="manager.disconnectPrinter('${printer.id}')">${t('dashboard.disconnect')}</button>
                <button class="btn btn-sm btn-primary" onclick="manager.connectPrinter('${printer.id}')">${t('dashboard.reconnect')}</button>
            `;
        }

        // Build hover actions HTML
        let hoverActionsHTML = '';
        const isPrinting = printer.status === 'printing';
        const isPaused = printer.status === 'paused';
        const isOnline = printer.status === 'online' || printer.status === 'idle' || isPrinting || isPaused;
        if (isPrinting || isPaused || isOnline) {
            let hoverBtns = '';
            if (isPrinting) {
                hoverBtns += `<button class="hover-btn" onclick="event.stopPropagation();manager.sendCommand('${printer.id}','pause')" title="${t('card.quick_pause')}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg></button>`;
            } else if (isPaused) {
                hoverBtns += `<button class="hover-btn" onclick="event.stopPropagation();manager.sendCommand('${printer.id}','resume')" title="${t('card.quick_resume')}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg></button>`;
            }
            if (isOnline) {
                hoverBtns += `<button class="hover-btn" onclick="event.stopPropagation();manager.toggleVideo('${printer.id}')" title="${t('card.quick_camera')}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg></button>`;
            }
            if (hoverBtns) {
                hoverActionsHTML = `<div class="card-hover-actions">${hoverBtns}</div>`;
            }
        }

        return `
            ${hoverActionsHTML}
            <div class="printer-card-header">
                <div>
                    <div class="printer-name">${this.escapeHtml(printer.name)}</div>
                    <div class="printer-model">${printer.model} · ${printer.ip_address || t('toast.no_ip')}</div>
                </div>
                <div class="header-actions">
                    <button class="btn btn-sm btn-outline" onclick="event.stopPropagation();manager.toggleVideo('${printer.id}')" title="${t('dashboard.live_video')}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
                    </button>
                    <span class="status-badge ${statusClass}">
                        <span class="status-dot"></span>${statusText}
                    </span>
                </div>
            </div>
            ${errorHTML}
            ${progressHTML}
            <div class="video-panel" id="video-${printer.id}" style="display:none;">
                <div class="video-wrapper">
                    <img src="" alt="Live Video" class="video-stream" id="video-img-${printer.id}"
                         style="opacity:0;">
                    <div class="video-placeholder" id="video-placeholder-${printer.id}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
                        <span>${t('dashboard.waiting_video')}</span>
                    </div>
                </div>
                <div class="video-inspect-area">
                    <button class="btn btn-sm btn-outline btn-inspect" onclick="manager.inspectPrint('${printer.id}')">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                        ${t('dashboard.print_inspection')}
                    </button>
                    <span class="cv-health-dot" id="cv-health-${printer.id}" title="${t('dashboard.cv_status')}">●</span>
                    <span class="inspect-status" id="inspect-status-${printer.id}"></span>
                </div>
                <div class="inspect-result" id="inspect-result-${printer.id}" style="display:none;"></div>
            </div>
            <div class="temp-grid">
                <div class="temp-item">
                    <span class="temp-label">${t('dashboard.nozzle')}</span>
                    <span class="temp-value">${this._formatTempInt(printer.nozzle_temp)} <span class="temp-target">/ ${this._formatTempInt(printer.target_nozzle_temp)}</span></span>
                </div>
                <div class="temp-item">
                    <span class="temp-label">${t('dashboard.bed')}</span>
                    <span class="temp-value">${this._formatTempInt(printer.bed_temp)} <span class="temp-target">/ ${this._formatTempInt(printer.target_bed_temp)}</span></span>
                </div>
                <div class="temp-item">
                    <span class="temp-label">${t('dashboard.chamber')}</span>
                    <span class="temp-value">${this._formatTempInt(printer.chamber_temp)}</span>
                </div>
                <div class="temp-item">
                    <span class="temp-label">${t('dashboard.layer')}</span>
                    <span class="temp-value">${printer.layer_num}/${printer.total_layers}</span>
                </div>
            </div>
            ${amsHTML}
            <div class="card-actions">
                ${actionsHTML}
            </div>
        `;
    }

    bindCardActions(card, printer) {
        card.querySelectorAll('button').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
            });
        });
        card.querySelectorAll('.ams-tray-clickable').forEach(tray => {
            tray.addEventListener('click', (e) => {
                e.stopPropagation();
                const pid = tray.dataset.printerId;
                const idx = parseInt(tray.dataset.trayIdx, 10);
                this.editAmsColor(pid, idx);
            });
        });
    }

    renderPrinterList() {
        const list = document.getElementById('printerListDetail');
        if (this.printers.length === 0) {
            list.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><path d="M6 14h12v8H6z"/></svg>
                    <p>${t('dashboard.no_printers')}</p>
                    <span>${t('dashboard.no_printers_hint')}</span>
                </div>
            `;
            return;
        }

        list.innerHTML = this.printers.map(printer => {
            const statusClass = printer.status;
            const statusText = this.getStatusText(printer.status);
            const statusColor = this.getStatusColor(printer.status);

            return `
                <div class="printer-list-item">
                    <div class="printer-list-info">
                        <div class="status-dot" style="background:${statusColor};box-shadow:0 0 6px ${statusColor};"></div>
                        <div>
                            <div style="font-weight:600;">${this.escapeHtml(printer.name)}</div>
                            <div style="font-size:12px;color:var(--text-muted);">${printer.model} · ${printer.ip_address}</div>
                        </div>
                        <span class="status-badge ${statusClass}">${statusText}</span>
                    </div>
                    <div class="printer-list-actions">
                        ${printer.status === 'offline'
                            ? `<button class="btn btn-sm btn-primary" onclick="manager.connectPrinter('${printer.id}')">${t('dashboard.connect')}</button>`
                            : `<button class="btn btn-sm btn-outline" onclick="manager.disconnectPrinter('${printer.id}')">${t('dashboard.disconnect')}</button>`
                        }
                        <button class="btn btn-sm btn-outline btn-danger" onclick="manager.removePrinter('${printer.id}')">${t('dashboard.delete')}</button>
                    </div>
                </div>
            `;
        }).join('');
    }

    // ==================== Print Queue ====================

    async loadQueue() {
        try {
            const res = await fetch('/api/queue');
            this.queue = await res.json();
            this.renderQueue();
        } catch (e) {
            console.error('Failed to load queue:', e);
        }
    }

    renderQueue() {
        const container = document.getElementById('queueContainer');
        if (this.queue.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
                    <p>${t('queue.empty_title')}</p>
                    <span>${t('queue.empty_hint')}</span>
                </div>
            `;
            return;
        }

        const statusMap = { waiting: t('misc.waiting'), printing: t('dashboard.printing'), completed: t('misc.completed'), cancelled: t('misc.cancelled') };
        const priorityLabels = { 0: '', 1: `<span class="priority-badge high">${t('queue.priority_high')}</span>`, 2: `<span class="priority-badge urgent">${t('queue.priority_urgent')}</span>` };

        container.innerHTML = this.queue.map((item, index) => {
            const priorityClass = item.priority === 2 ? 'priority-urgent' : item.priority === 1 ? 'priority-high' : 'priority-normal';
            return `
            <div class="queue-item ${priorityClass}" draggable="true" data-queue-id="${item.id}" data-index="${index}">
                <div class="queue-drag-handle" title="${t('queue.drag_reorder')}">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="18" x2="16" y2="18"/></svg>
                </div>
                <div class="queue-info">
                    <div class="queue-rank">#${index + 1}</div>
                    <div class="queue-detail">
                        <div class="queue-file">${this.escapeHtml(item.file_name)} ${priorityLabels[item.priority] || ''}</div>
                        <div class="queue-meta">
                            ${this.escapeHtml(item.printer_name)} · ${this.escapeHtml(item.material)} · ${item.estimated_time ? item.estimated_time + 'min' : t('queue.unknown_time')}
                            ${item.notes ? ' · ' + this.escapeHtml(item.notes) : ''}
                            ${item.subsystem ? ' · <span class="subsystem-tag">' + this.escapeHtml(item.subsystem) + '</span>' : ''}
                        </div>
                    </div>
                </div>
                <span class="queue-status ${item.status}">${statusMap[item.status] || item.status}</span>
                <div class="queue-actions">
                    ${item.status === 'waiting' ? `
                        <button class="btn btn-sm btn-primary" onclick="manager.startPrint('${this.escapeJs(item.printer_id)}', '${this.escapeJs(item.file_name)}')">${t('queue.start_print')}</button>
                    ` : ''}
                    <button class="btn btn-sm btn-outline btn-danger" onclick="manager.removeQueueItem('${item.id}')">${t('dashboard.delete')}</button>
                </div>
            </div>
        `;}).join('');

        this.bindQueueDragDrop();
    }

    bindQueueDragDrop() {
        const container = document.getElementById('queueContainer');
        let draggedItem = null;

        // Remove old listeners by replacing container content (already done by innerHTML)
        // Use event delegation on container
        container.ondragstart = (e) => {
            const item = e.target.closest('.queue-item[draggable]');
            if (!item) return;
            draggedItem = item;
            item.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', item.dataset.queueId);
        };

        container.ondragend = (e) => {
            const item = e.target.closest('.queue-item[draggable]');
            if (!item) return;
            item.classList.remove('dragging');
            draggedItem = null;
            container.querySelectorAll('.queue-item').forEach(i => i.classList.remove('drag-over'));
        };

        container.ondragover = (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const item = e.target.closest('.queue-item[draggable]');
            if (item && item !== draggedItem) {
                container.querySelectorAll('.queue-item').forEach(i => i.classList.remove('drag-over'));
                item.classList.add('drag-over');
            }
        };

        container.ondragleave = (e) => {
            const item = e.target.closest('.queue-item[draggable]');
            if (item) item.classList.remove('drag-over');
        };

        container.ondrop = (e) => {
            e.preventDefault();
            const item = e.target.closest('.queue-item[draggable]');
            if (!item || !draggedItem || draggedItem === item) return;
            item.classList.remove('drag-over');
            const allItems = [...container.querySelectorAll('.queue-item[draggable]')];
            const fromIndex = allItems.indexOf(draggedItem);
            const toIndex = allItems.indexOf(item);
            if (fromIndex !== -1 && toIndex !== -1) {
                if (fromIndex < toIndex) {
                    container.insertBefore(draggedItem, item.nextSibling);
                } else {
                    container.insertBefore(draggedItem, item);
                }
                const newOrder = [...container.querySelectorAll('.queue-item[draggable]')].map(el => el.dataset.queueId);
                this.reorderQueue(newOrder);
            }
        };
    }

    async addQueueItem(data) {
        if (this._queueFile) {
            if (this._queueAnalysis && this._queueAnalysis._uploadPath) {
                data.file_path = this._queueAnalysis._uploadPath;
            } else {
                const formData = new FormData();
                formData.append('file', this._queueFile);
                formData.append('printer_id', data.printer_id);
                formData.append('material', data.material || 'PLA');
                try {
                    const uploadRes = await fetch('/api/queue/upload', {
                        method: 'POST',
                        body: formData,
                    });
                    const uploadResult = await uploadRes.json();
                    if (uploadResult.success) {
                        data.file_path = uploadResult.path;
                        const analysis = uploadResult.analysis;
                        if (analysis) {
                            if (!data.estimated_time && analysis.estimated_time_minutes > 0) {
                                data.estimated_time = Math.round(analysis.estimated_time_minutes);
                            }
                            data._analysis = analysis;
                        }
                    }
                } catch (e) {
                    console.error('Queue file upload failed:', e);
                }
            }
        }
        try {
            const res = await fetch('/api/queue', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this._queueFile = null;
                this._queueAnalysis = null;
                this.showToast(t('toast.queue_added'), 'success');
                closeQueueModal();
                this.loadQueue();
            } else {
                this.showToast(result.message || t('toast.add_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    onQueuePrinterChange() {
        const printerId = document.getElementById('queuePrinter').value;
        this._loadQueueFileDropdown(printerId);
    }

    async _loadQueueFileDropdown(printerId) {
        const select = document.getElementById('queueFileSelect');
        if (!printerId) {
            select.innerHTML = '<option value="">Select existing file from printer...</option>';
            return;
        }
        try {
            const res = await fetch(`/api/printers/${printerId}/files`);
            const data = await res.json();
            let html = '<option value="">Select existing file from printer...</option>';
            if (data.files && data.files.length > 0) {
                data.files.forEach(f => {
                    html += `<option value="${this.escapeJs(f)}">${this.escapeHtml(f)}</option>`;
                });
            } else {
                html += '<option value="" disabled>No files on this printer</option>';
            }
            select.innerHTML = html;
        } catch (e) {
            select.innerHTML = '<option value="">Load failed</option>';
        }
    }

    onQueueFileSelected() {
        const input = document.getElementById('queueFileInput');
        const file = input.files[0];
        if (!file) return;

        const validExts = ['.gcode', '.3mf', '.gcode.3mf'];
        const name = file.name.toLowerCase();
        const isValid = validExts.some(ext => name.endsWith(ext));
        if (!isValid) {
            this.showToast(t('toast.file_type_error'), 'error');
            input.value = '';
            return;
        }
        if (file.size > 200 * 1024 * 1024) {
            this.showToast(t('toast.file_size_error'), 'error');
            input.value = '';
            return;
        }

        this._queueFile = file;
        document.getElementById('queueFileName').value = file.name;
        const info = document.getElementById('queueFileInfo');
        info.style.display = 'block';
        info.innerHTML = `<span style="color:var(--accent-green);">${this.escapeHtml(file.name)}</span> (${(file.size / 1024 / 1024).toFixed(1)} MB)`;
        document.getElementById('queueUploadZone').style.borderColor = 'var(--accent-green)';

        const isGcode = file.name.toLowerCase().endsWith('.gcode') || file.name.toLowerCase().endsWith('.gcode.3mf');
        const btn = document.getElementById('gcodeAnalyzeBtn');
        const panel = document.getElementById('gcodeAnalysis');
        if (isGcode) {
            if (btn) btn.style.display = 'inline-flex';
            if (panel) panel.style.display = 'none';
            this._queueAnalysis = null;
        } else {
            if (btn) btn.style.display = 'none';
            if (panel) panel.style.display = 'none';
            this._queueAnalysis = null;
        }
    }

    analyzeGcodeNow() {
        const file = this._queueFile;
        if (!file) return;
        this._analyzeSelectedFile(file);
    }

    async _analyzeSelectedFile(file) {
        const panel = document.getElementById('gcodeAnalysis');
        panel.style.display = 'block';
        const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
        setVal('gaSlicerTime', 'Parsing...');
        setVal('gaMaterial', '--');
        setVal('gaLength', '--');
        setVal('gaLayers', '--');
        setVal('gaBbox', '--');
        setVal('gaLines', '--');
        setVal('gaTotalLines', '--');

        try {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('material', document.getElementById('queueMaterial')?.value || 'PLA');
            const res = await fetch('/api/queue/upload', { method: 'POST', body: formData });
            const result = await res.json();
            const analysis = result.analysis;
            if (analysis) {
                if (analysis.error) {
                    setVal('gaSlicerTime', 'Parse error');
                    console.error('G-code parse error:', analysis.error);
                    panel.classList.remove('gcode-analysis-loaded');
                    return;
                }
                this._queueAnalysis = analysis;
                this._queueAnalysis._uploadPath = result.path;
                const mins = Math.round(analysis.estimated_time_minutes);
                if (mins > 0) {
                    document.getElementById('queueTime').value = mins;
                }
                setVal('gaSlicerTime', mins > 0 ? `${mins} min` : 'N/A');
                setVal('gaMaterial', `${analysis.material_grams.toFixed(1)} g`);
                setVal('gaLength', `${analysis.filament_length_mm.toFixed(0)} mm`);
                setVal('gaLayers', analysis.layer_count > 0 ? `${analysis.layer_count} layers` : 'N/A');
                const bb = analysis.bounding_box;
                if (bb && bb.x_max > bb.x_min) {
                    setVal('gaBbox', `${(bb.x_max - bb.x_min).toFixed(0)}×${(bb.y_max - bb.y_min).toFixed(0)}×${(bb.z_max - bb.z_min).toFixed(0)} mm`);
                } else {
                    setVal('gaBbox', 'N/A');
                }
                setVal('gaLines', `${analysis.print_lines.toLocaleString()} lines`);
                setVal('gaTotalLines', `${analysis.total_lines.toLocaleString()} lines`);
                panel.classList.add('gcode-analysis-loaded');
            } else {
                setVal('gaSlicerTime', 'Parse failed');
                panel.classList.remove('gcode-analysis-loaded');
            }
        } catch (e) {
            setVal('gaSlicerTime', 'Parse failed');
            panel.classList.remove('gcode-analysis-loaded');
        }
    }

    onQueueFileSelectChange() {
        const filename = document.getElementById('queueFileSelect').value;
        if (filename) {
            document.getElementById('queueFileName').value = filename;
            this._queueFile = null;
            document.getElementById('queueFileInfo').style.display = 'none';
            document.getElementById('queueUploadZone').style.borderColor = '';
            document.getElementById('queueFileInput').value = '';
        }
    }

    async removeQueueItem(id) {
        try {
            await fetch(`/api/queue/${id}`, { method: 'DELETE' });
            this.showToast(t('toast.queue_removed'), 'info');
            this.loadQueue();
        } catch (e) {
            this.showToast(t('toast.remove_failed'), 'error');
        }
    }

    async clearQueue() {
        if (!(await this.showConfirm(t('confirm.title_clear_queue'), t('confirm.clear_queue')))) return;
        try {
            await fetch('/api/queue/clear', { method: 'POST' });
            this.showToast(t('toast.queue_cleared'), 'info');
            this.loadQueue();
        } catch (e) {
            this.showToast(t('toast.clear_failed'), 'error');
        }
    }

    async sortQueue(mode) {
        try {
            const res = await fetch('/api/queue/sort', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode }),
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.queue = result.queue;
                this.renderQueue();
                const modeNames = { default: t('queue.default_sort_toast'), smart: t('queue.smart_sort_toast') };
                this.showToast(t('queue.sorted_by', modeNames[mode] || mode), 'info');
            }
        } catch (e) {
            this.showToast(t('toast.sort_failed'), 'error');
        }
    }

    async reorderQueue(orderedIds) {
        try {
            const res = await fetch('/api/queue/reorder', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ordered_ids: orderedIds }),
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.queue = result.queue;
                this.renderQueue();
            }
        } catch (e) {
            this.showToast(t('toast.drag_reorder_failed'), 'error');
        }
    }

    // ==================== Smart Scheduling ====================

    async previewSchedule() {
        const btn = document.getElementById('btnPreviewSchedule');
        const badge = document.getElementById('scheduleBadge');
        const body = document.getElementById('schedulePanelBody');
        btn.disabled = true;
        btn.textContent = 'Calculating...';
        try {
            const weights = this._getScheduleWeights();
            const params = new URLSearchParams();
            Object.entries(weights).forEach(([k, v]) => {
                if (v > 0) params.set(k, v);
            });
            const url = '/api/schedule/preview' + (params.toString() ? '?' + params.toString() : '');
            const res = await fetch(url);
            const data = await res.json();
            this._scheduleData = data;
            badge.textContent = `${data.total_jobs} tasks`;
            badge.className = 'badge badge-success';

            let html = '';
            if (data.plan && data.plan.length > 0) {
                html += '<div class="schedule-plan">';
                data.plan.forEach((printerPlan, idx) => {
                    const statusClass = printerPlan.printer_status === 'idle' ? 'idle' :
                        printerPlan.printer_status === 'printing' ? 'printing' : 'other';
                    html += `
                        <div class="schedule-printer-group">
                            <div class="schedule-printer-header">
                                <span class="printer-dot ${statusClass}"></span>
                                <strong>${printerPlan.printer_name}</strong>
                                <span class="schedule-printer-status">${this.statusLabel(printerPlan.printer_status)}</span>
                            </div>
                            <div class="schedule-items">
                    `;
                    printerPlan.items.forEach((item, i) => {
                        const timeStr = this.formatTime(item.estimated_time * 60);
                        const scoreColor = item.score_total >= 70 ? 'var(--green)' :
                            item.score_total >= 40 ? 'var(--yellow)' : 'var(--red)';
                        const scoreLabels = data.dimensions || [];
                        html += `
                            <div class="schedule-item ${i === 0 ? 'schedule-item-next' : ''}">
                                <div class="schedule-item-rank">${i + 1}</div>
                                <div class="schedule-item-info">
                                    <div class="schedule-item-name" title="${item.file_name}">${item.file_name}</div>
                                    <div class="schedule-item-meta">
                                        ${item.subsystem ? `<span class="tag tag-subsystem">${item.subsystem}</span>` : ''}
                                        <span>⏱ ${timeStr}</span>
                                        <span>⭐ ${item.priority}</span>
                                        <span>🧵 ${item.material}</span>
                                    </div>
                                </div>
                                <div class="schedule-item-score" style="color:${scoreColor}">
                                    <div class="score-value">${item.score_total}</div>
                                    <div class="score-label">Score</div>
                                </div>
                                <div class="schedule-item-breakdown">
                                    <span title="Priority">P:${item.score_priority}</span>
                                    <span title="Time">T:${item.score_time}</span>
                                    <span title="Printer">M:${item.score_printer}</span>
                                    <span title="Subsystem">S:${item.score_subsystem}</span>
                                    ${item.score_robot != null ? `<span title="Robot">R:${item.score_robot}</span>` : ''}
                                    ${item.score_assigned != null ? `<span title="Assigned">A:${item.score_assigned}</span>` : ''}
                                </div>
                            </div>
                        `;
                    });
                    html += `</div></div>`;
                });
                html += '</div>';

                const dimLabels = data.dimensions
                    ? data.dimensions.map(d => `${d.label}×${d.weight}%`).join(' + ')
                    : 'P×40% + T×25% + M×20% + S×15%';
                html += `
                    <div class="schedule-legend">
                        <span>Score = ${dimLabels}</span>
                        <span>P=Priority T=Time M=Printer status S=Subsystem continuity R=Robot A=Assigned</span>
                    </div>
                `;
            } else {
                html = '<p class="schedule-hint">No tasks to print.</p>';
            }
            body.innerHTML = html;
            this.showToast(`Score calculation completed, ${data.total_jobs} tasks total`, 'success');
        } catch (e) {
            body.innerHTML = '<p class="schedule-hint" style="color:var(--red);">Calculation failed, please retry.</p>';
            this.showToast(t('toast.score_failed'), 'error');
        }
        btn.disabled = false;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>Calculate Score`;
    }

    async applySchedule() {
        const btn = document.getElementById('btnApplySchedule');
        btn.disabled = true;
        btn.textContent = 'Applying...';
        try {
            const weights = this._getScheduleWeights();
            const res = await fetch('/api/schedule/apply', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ weights }),
            });
            const data = await res.json();
            if (data.status === 'ok') {
                this.queue = data.queue;
                this.renderQueue();
                this.showToast(t('toast.apply_done'), 'success');
            }
        } catch (e) {
            this.showToast(t('toast.apply_failed'), 'error');
        }
        btn.disabled = false;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polyline points="20 6 9 17 4 12"/></svg>Apply Sort`;
    }

    // ==================== Smart Scheduling Weight Config ====================

    _getDefaultWeights() {
        return {
            priority: 40,
            time: 25,
            printer: 20,
            subsystem: 15,
            robot: 0,
            assigned: 0,
        };
    }

    _getScheduleWeights() {
        try {
            const saved = localStorage.getItem('xploreprint_schedule_weights');
            if (saved) {
                return JSON.parse(saved);
            }
        } catch (e) { /* ignore */ }
        return this._getDefaultWeights();
    }

    loadWeightsToUI() {
        this._restoreWeightsCollapse();
        const weights = this._getScheduleWeights();
        document.getElementById('weightPriority').value = weights.priority || 0;
        document.getElementById('weightTime').value = weights.time || 0;
        document.getElementById('weightPrinter').value = weights.printer || 0;
        document.getElementById('weightSubsystem').value = weights.subsystem || 0;
        document.getElementById('weightRobot').value = weights.robot || 0;
        document.getElementById('weightAssigned').value = weights.assigned || 0;
        this.updateWeightLabels();
    }

    updateWeightLabels() {
        const get = (id) => parseInt(document.getElementById(id).value || 0);
        document.getElementById('weightPriorityValue').textContent = get('weightPriority') + '%';
        document.getElementById('weightTimeValue').textContent = get('weightTime') + '%';
        document.getElementById('weightPrinterValue').textContent = get('weightPrinter') + '%';
        document.getElementById('weightSubsystemValue').textContent = get('weightSubsystem') + '%';
        document.getElementById('weightRobotValue').textContent = get('weightRobot') + '%';
        document.getElementById('weightAssignedValue').textContent = get('weightAssigned') + '%';
        const total = get('weightPriority') + get('weightTime') + get('weightPrinter') + get('weightSubsystem') + get('weightRobot') + get('weightAssigned');
        document.getElementById('weightTotal').textContent = total;
    }

    resetWeights() {
        const def = this._getDefaultWeights();
        document.getElementById('weightPriority').value = def.priority;
        document.getElementById('weightTime').value = def.time;
        document.getElementById('weightPrinter').value = def.printer;
        document.getElementById('weightSubsystem').value = def.subsystem;
        document.getElementById('weightRobot').value = def.robot;
        document.getElementById('weightAssigned').value = def.assigned;
        this.updateWeightLabels();
        this.showToast(t('toast.weights_reset'), 'info');
    }

    saveWeights() {
        const get = (id) => parseInt(document.getElementById(id).value || 0);
        const weights = {
            priority: get('weightPriority'),
            time: get('weightTime'),
            printer: get('weightPrinter'),
            subsystem: get('weightSubsystem'),
            robot: get('weightRobot'),
            assigned: get('weightAssigned'),
        };
        try {
            localStorage.setItem('xploreprint_schedule_weights', JSON.stringify(weights));
            this.showToast(t('toast.weights_saved'), 'success');
        } catch (e) {
            this.showToast('Save failed', 'error');
        }
    }

    toggleWeights() {
        const panel = document.getElementById('scheduleWeights');
        if (!panel) return;
        const collapsed = panel.classList.toggle('collapsed');
        try {
            localStorage.setItem('xploreprint_weights_collapsed', collapsed ? '1' : '0');
        } catch (e) { /* ignore */ }
    }

    _restoreWeightsCollapse() {
        try {
            const val = localStorage.getItem('xploreprint_weights_collapsed');
            const panel = document.getElementById('scheduleWeights');
            if (panel && val === '1') {
                panel.classList.add('collapsed');
            }
        } catch (e) { /* ignore */ }
    }

    async startScheduledJobs() {
        const btn = document.getElementById('btnStartSchedule');
        btn.disabled = true;
        btn.textContent = 'Starting...';
        try {
            const res = await fetch('/api/schedule/start', { method: 'POST' });
            const data = await res.json();
            const started = data.started || [];
            const skipped = data.skipped || [];
            const errors = data.errors || [];

            if (started.length > 0) {
                const names = started.map(s => `${s.printer_name}: ${s.file}`).join(', ');
                this.showToast(`Started: ${names}`, 'success');
            }
            if (skipped.length > 0) {
                const reasons = skipped.map(s => `${s.printer_name}: ${s.reason}`).join('; ');
                this.showToast(`Skipped: ${reasons}`, 'info');
            }
            if (errors.length > 0) {
                errors.forEach(e => this.showToast(`Error: ${e.file} - ${e.reason}`, 'error'));
            }
            if (started.length === 0 && errors.length === 0) {
                this.showToast('No tasks to start', 'info');
            }
            this.loadPrinters();
        } catch (e) {
            this.showToast(t('toast.start_failed'), 'error');
        }
        btn.disabled = false;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>${t('queue.confirm_start')}`;
    }

    statusLabel(status) {
        const map = {
            'idle': t('status.idle'), 'online': t('status.online'), 'printing': t('dashboard.printing'),
            'paused': t('status.paused'), 'error': t('dashboard.error'), 'finishing': t('status.finishing'),
            'offline': t('status.offline'),
        };
        return map[status] || status;
    }

    // ==================== Filament Inventory ====================

    async loadFilaments() {
        try {
            const res = await fetch('/api/filaments');
            this.filaments = await res.json();
            this.renderFilaments();
            // Update alert count badge
            const lowCount = this.filaments.filter(f => f.is_low_stock).length;
            const badge = document.getElementById('filamentAlertCount');
            if (badge) {
                if (lowCount > 0) {
                    badge.textContent = lowCount;
                    badge.style.display = '';
                } else {
                    badge.style.display = 'none';
                }
            }
        } catch (e) {
            console.error('Failed to load filaments:', e);
        }
    }

    renderFilaments() {
        const grid = document.getElementById('filamentGrid');
        if (this.filaments.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>
                    <p>No filament records yet</p>
                    <span>Add filament to track inventory and usage</span>
                </div>
            `;
            return;
        }

        grid.innerHTML = this.filaments.map(f => {
            const usage = f.usage_percent || 0;
            let barClass = '';
            if (usage > 80) barClass = 'critical';
            else if (usage > 60) barClass = 'low';

            const linkedTrays = this._findLinkedAmsTrays(f.id);
            const linkedBadge = linkedTrays.length > 0
                ? `<span class="filament-ams-badge" title="AMS Loaded: ${linkedTrays.join(', ')}">📦 AMS</span>`
                : '';

            const isLow = f.is_low_stock;
            const lowBadge = isLow ? `<span class="filament-low-badge">⚠️ ${t('filaments.low_stock')}</span>` : '';
            const batchTag = f.batch_number ? `<span class="filament-batch-tag">${this.escapeHtml(f.batch_number)}</span>` : '';
            const daysLeft = f.days_remaining !== null && f.days_remaining !== undefined
                ? `<span class="filament-days-left ${f.days_remaining <= 3 ? 'urgent' : ''}">${t('filaments.days_remaining', f.days_remaining)}</span>`
                : '';

            return `
                <div class="filament-card ${isLow ? 'filament-card-low' : ''}">
                    <div class="filament-header">
                        <div class="filament-swatch" style="background-color:${f.color};"></div>
                        <div style="flex:1;min-width:0;">
                            <div class="filament-name">${f.material} ${f.color_name} ${linkedBadge} ${lowBadge}</div>
                            <div class="filament-brand">${f.brand || t('filaments.no_brand')} ${batchTag}</div>
                        </div>
                    </div>
                    <div class="filament-usage">
                        <div class="filament-usage-header">
                            <span>${t('filaments.used', usage + '%')}</span>
                            <span>${f.remaining_weight.toFixed(0)}g / ${f.total_weight}g</span>
                        </div>
                        <div class="filament-usage-bar">
                            <div class="filament-usage-fill ${barClass}" style="width:${Math.min(usage, 100)}%;"></div>
                        </div>
                    </div>
                    <div class="filament-stats">
                        <div class="filament-stat">
                            <span class="label">${t('filaments.remaining_label')}</span>
                            <span class="value">${f.remaining_weight.toFixed(0)}g ${daysLeft}</span>
                        </div>
                        <div class="filament-stat">
                            <span class="label">${t('filaments.price_label')}</span>
                            <span class="value">¥${f.price.toFixed(2)}</span>
                        </div>
                    </div>
                    <div class="filament-actions">
                        <button class="btn btn-sm btn-outline" onclick="manager.openFilamentCheckout('${f.id}')">${t('filaments.checkout')}</button>
                        <button class="btn btn-sm btn-outline" onclick="manager.openFilamentReturn('${f.id}')">${t('filaments.return_filament')}</button>
                        <button class="btn btn-sm btn-outline" onclick="manager.toggleFilamentTransactions('${f.id}')">${t('filaments.view_history')}</button>
                        <button class="btn btn-sm btn-outline" onclick="manager.editFilament('${f.id}')">${t('dashboard.edit')}</button>
                        <button class="btn btn-sm btn-outline btn-danger" onclick="manager.removeFilament('${f.id}')">${t('dashboard.delete')}</button>
                    </div>
                    <div class="filament-transactions" id="filamentTxn_${f.id}" style="display:none;"></div>
                </div>
            `;
        }).join('');
    }

    async addFilamentData(data) {
        try {
            const res = await fetch('/api/filaments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.showToast(t('toast.filament_added'), 'success');
                closeFilamentModal();
                this.loadFilaments();
            } else {
                this.showToast(result.message || t('toast.add_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    async removeFilament(id) {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.delete_filament')))) return;
        try {
            await fetch(`/api/filaments/${id}`, { method: 'DELETE' });
            this.showToast(t('toast.filament_deleted'), 'info');
            this.loadFilaments();
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    // ==================== Filament Alerts ====================

    async toggleFilamentAlerts() {
        const panel = document.getElementById('filamentAlerts');
        if (panel.style.display === 'none') {
            panel.style.display = '';
            await this.loadFilamentAlerts();
        } else {
            panel.style.display = 'none';
        }
    }

    async loadFilamentAlerts() {
        const panel = document.getElementById('filamentAlerts');
        try {
            const res = await fetch('/api/filaments/alerts');
            const alerts = await res.json();
            if (alerts.length === 0) {
                panel.innerHTML = `<div class="filament-alert-empty">✅ ${t('filaments.no_alerts')}</div>`;
            } else {
                panel.innerHTML = alerts.map(a => {
                    const days = a.days_remaining !== null ? t('filaments.days_remaining', a.days_remaining) : t('filaments.remaining_days_unknown');
                    const suggestion = a.purchase_suggestion > 0 ? t('filaments.purchase_suggestion', a.purchase_suggestion) : '';
                    const dailyRate = a.daily_usage_rate > 0 ? t('filaments.daily_usage', a.daily_usage_rate) : '';
                    return `
                        <div class="filament-alert-item">
                            <div class="filament-alert-swatch" style="background:${a.color};"></div>
                            <div class="filament-alert-info">
                                <div class="filament-alert-name">${this.escapeHtml(a.material)} ${this.escapeHtml(a.color_name)}</div>
                                <div class="filament-alert-meta">
                                    <span>⚠️ ${a.remaining_weight.toFixed(0)}g / ${a.low_stock_threshold}g</span>
                                    <span>${days}</span>
                                    ${dailyRate ? `<span>${dailyRate}</span>` : ''}
                                </div>
                            </div>
                            ${suggestion ? `<span class="filament-alert-suggest">${suggestion}</span>` : ''}
                        </div>
                    `;
                }).join('');
            }
            // Update alert count badge
            const badge = document.getElementById('filamentAlertCount');
            if (alerts.length > 0) {
                badge.textContent = alerts.length;
                badge.style.display = '';
            } else {
                badge.style.display = 'none';
            }
        } catch (e) {
            panel.innerHTML = `<div class="filament-alert-empty">Error loading alerts</div>`;
        }
    }

    // ==================== Filament Checkout / Return ====================

    openFilamentCheckout(filamentId) {
        const f = this.filaments.find(x => x.id === filamentId);
        if (!f) return;
        document.getElementById('checkoutFilamentId').value = filamentId;
        document.getElementById('checkoutFilamentName').textContent = `${f.material} ${f.color_name} (${f.remaining_weight.toFixed(0)}g ${t('filaments.remaining_label')})`;
        document.getElementById('checkoutPerson').value = '';
        document.getElementById('checkoutAmount').value = '';
        document.getElementById('checkoutNotes').value = '';
        // Populate competitions dropdown
        this._populateCheckoutCompetitions();
        document.getElementById('filamentCheckoutModal').classList.add('active');
    }

    async _populateCheckoutCompetitions() {
        const sel = document.getElementById('checkoutCompetition');
        sel.innerHTML = '<option value="">--</option>';
        try {
            const res = await fetch('/api/competitions');
            const comps = await res.json();
            comps.forEach(c => {
                sel.innerHTML += `<option value="${c.id}">${this.escapeHtml(c.name)}</option>`;
            });
        } catch (e) { /* silent */ }
    }

    closeFilamentCheckoutModal() {
        document.getElementById('filamentCheckoutModal').classList.remove('active');
    }

    async submitFilamentCheckout(event) {
        event.preventDefault();
        const id = document.getElementById('checkoutFilamentId').value;
        const data = {
            person: document.getElementById('checkoutPerson').value.trim(),
            amount: parseFloat(document.getElementById('checkoutAmount').value),
            notes: document.getElementById('checkoutNotes').value.trim(),
            competition_id: document.getElementById('checkoutCompetition').value,
        };
        try {
            const res = await fetch(`/api/filaments/${id}/checkout`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            if (res.ok) {
                this.showToast(t('filaments.toast_checkout_success'), 'success');
                this.closeFilamentCheckoutModal();
                this.loadFilaments();
            } else {
                const err = await res.json();
                this.showToast(err.message || t('toast.operation_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    openFilamentReturn(filamentId) {
        const f = this.filaments.find(x => x.id === filamentId);
        if (!f) return;
        document.getElementById('returnFilamentId').value = filamentId;
        document.getElementById('returnFilamentName').textContent = `${f.material} ${f.color_name} (${f.remaining_weight.toFixed(0)}g ${t('filaments.remaining_label')})`;
        document.getElementById('returnPerson').value = '';
        document.getElementById('returnAmount').value = '';
        document.getElementById('returnNotes').value = '';
        document.getElementById('filamentReturnModal').classList.add('active');
    }

    closeFilamentReturnModal() {
        document.getElementById('filamentReturnModal').classList.remove('active');
    }

    async submitFilamentReturn(event) {
        event.preventDefault();
        const id = document.getElementById('returnFilamentId').value;
        const data = {
            person: document.getElementById('returnPerson').value.trim(),
            amount: parseFloat(document.getElementById('returnAmount').value),
            notes: document.getElementById('returnNotes').value.trim(),
        };
        try {
            const res = await fetch(`/api/filaments/${id}/return`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            if (res.ok) {
                this.showToast(t('filaments.toast_return_success'), 'success');
                this.closeFilamentReturnModal();
                this.loadFilaments();
            } else {
                const err = await res.json();
                this.showToast(err.message || t('toast.operation_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    // ==================== Filament Transaction History ====================

    async toggleFilamentTransactions(filamentId) {
        const el = document.getElementById(`filamentTxn_${filamentId}`);
        if (!el) return;
        if (el.style.display === 'none') {
            el.style.display = '';
            try {
                const res = await fetch(`/api/filaments/transactions?filament_id=${filamentId}&limit=20`);
                const txns = await res.json();
                if (txns.length === 0) {
                    el.innerHTML = `<div class="filament-txn-empty">${t('filaments.no_transactions')}</div>`;
                } else {
                    const typeIcons = { checkout: '\u2197\uFE0F', return: '\u2198\uFE0F', print: '\u{1F5A8}\uFE0F' };
                    const typeLabels = { checkout: t('filaments.transaction_checkout'), return: t('filaments.transaction_return'), print: t('filaments.transaction_print') };
                    el.innerHTML = `<div class="filament-txn-list">${txns.map(tx => {
                        const icon = typeIcons[tx.type] || '\u2022';
                        const label = typeLabels[tx.type] || tx.type;
                        const amt = tx.amount > 0 ? `+${tx.amount.toFixed(0)}g` : `${tx.amount.toFixed(0)}g`;
                        const time = tx.timestamp ? tx.timestamp.replace('T', ' ').substring(0, 16) : '';
                        return `<div class="filament-txn-item">
                            <span class="filament-txn-icon">${icon}</span>
                            <span class="filament-txn-label">${label}</span>
                            <span class="filament-txn-person">${this.escapeHtml(tx.person)}</span>
                            <span class="filament-txn-amount ${tx.amount > 0 ? 'positive' : 'negative'}">${amt}</span>
                            <span class="filament-txn-time">${time}</span>
                            ${tx.notes ? `<span class="filament-txn-notes">${this.escapeHtml(tx.notes)}</span>` : ''}
                        </div>`;
                    }).join('')}</div>`;
                }
            } catch (e) {
                el.innerHTML = `<div class="filament-txn-empty">Error loading transactions</div>`;
            }
        } else {
            el.style.display = 'none';
        }
    }

    async loadFilamentPresets() {
        if (this._filamentPresets.length > 0) return;
        try {
            const res = await fetch('/api/filament-presets');
            this._filamentPresets = await res.json();
            this._populatePresetDropdown();
        } catch (e) {
            console.error('Failed to load filament presets:', e);
        }
    }

    _populatePresetDropdown() {
        const select = document.getElementById('filPreset');
        if (!select) return;
        select.innerHTML = '<option value="">-- Manual input (no preset) --</option>';
        for (const mat of this._filamentPresets) {
            const optgroup = document.createElement('optgroup');
            optgroup.label = `${mat.material}  (¥${mat.price})`;
            for (const color of mat.colors) {
                const option = document.createElement('option');
                option.value = JSON.stringify({
                    material: mat.material,
                    color_name: color.name,
                    color: color.hex,
                    price: mat.price,
                });
                option.textContent = `${mat.material} - ${color.name}`;
                optgroup.appendChild(option);
            }
            select.appendChild(optgroup);
        }
    }

    onFilamentPresetChange() {
        const select = document.getElementById('filPreset');
        const val = select.value;
        if (!val) return;
        try {
            const preset = JSON.parse(val);
            document.getElementById('filMaterial').value = preset.material;
            document.getElementById('filBrand').value = 'Bambu Lab';
            document.getElementById('filColorName').value = preset.color_name;
            document.getElementById('filColor').value = preset.color;
            document.getElementById('filPrice').value = preset.price;
        } catch (e) {
            console.error('Failed to parse preset:', e);
        }
    }

    editFilament(id) {
        const filament = this.filaments.find(f => f.id === id);
        if (!filament) {
            this.showToast('Filament does not exist', 'error');
            return;
        }
        document.getElementById('filEditId').value = filament.id;
        document.getElementById('filPreset').value = '';
        document.getElementById('filMaterial').value = filament.material;
        document.getElementById('filBrand').value = filament.brand || '';
        document.getElementById('filColorName').value = filament.color_name || '';
        document.getElementById('filColor').value = filament.color || '#3B82F6';
        document.getElementById('filWeight').value = filament.total_weight;
        document.getElementById('filSpoolWeight').value = filament.spool_weight || 0;
        document.getElementById('filPrice').value = filament.price || 0;
        document.getElementById('filThreshold').value = filament.low_stock_threshold || 200;
        document.getElementById('filBatch').value = filament.batch_number || '';
        document.getElementById('filOpenedDate').value = filament.opened_date || '';
        document.getElementById('filNotes').value = filament.notes || '';
        document.getElementById('filamentModalTitle').textContent = 'Edit Filament';
        document.getElementById('filamentSubmitBtn').textContent = 'Save Changes';
        document.getElementById('filamentModal').classList.add('active');
        this.loadFilamentPresets();
    }

    async updateFilamentData(id, data) {
        try {
            const res = await fetch(`/api/filaments/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.showToast('Filament updated', 'success');
                closeFilamentModal();
                this.loadFilaments();
            } else {
                this.showToast(result.message || t('toast.update_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    // ==================== AMS - Filament Library Sync ====================

    async syncAmsToInventory(printerId) {
        try {
            this.showToast('Syncing AMS to inventory...', 'info');
            const res = await fetch(`/api/printers/${printerId}/ams/sync`, {
                method: 'POST',
            });
            const result = await res.json();
            if (result.success) {
                this.showToast(result.message, 'success');
                this.loadFilaments();
            } else {
                this.showToast('Sync failed: ' + (result.message || 'Unknown error'), 'error');
            }
        } catch (e) {
            this.showToast('Sync failed: Network error', 'error');
        }
    }

    _findLinkedAmsTrays(filamentId) {
        const trays = [];
        this.printers.forEach(printer => {
            if (printer.ams_units) {
                printer.ams_units.forEach(tray => {
                    if (tray.linked_filament_id === filamentId) {
                        trays.push(`${printer.name} Slot ${tray.tray_id}`);
                    }
                });
            }
        });
        return trays;
    }

    // ==================== Print History ====================

    async loadHistory() {
        try {
            const [histRes, statsRes] = await Promise.all([
                fetch('/api/history?limit=50'),
                fetch('/api/history/stats')
            ]);
            const history = await histRes.json();
            const stats = await statsRes.json();
            this.renderHistoryStats(stats);
            this.renderHistoryTable(history);
        } catch (e) {
            console.error('Failed to load history:', e);
        }
    }

    renderHistoryStats(stats) {
        const container = document.getElementById('historyStats');
        container.innerHTML = `
            <div class="history-stat-card">
                <div class="label">${t('history.total_prints')}</div>
                <div class="value">${stats.total}</div>
            </div>
            <div class="history-stat-card">
                <div class="label">${t('history.success_count')}</div>
                <div class="value success">${stats.success}</div>
            </div>
            <div class="history-stat-card">
                <div class="label">${t('history.failed_count')}</div>
                <div class="value failed">${stats.failed}</div>
            </div>
            <div class="history-stat-card">
                <div class="label">${t('history.success_rate')}</div>
                <div class="value">${stats.success_rate}%</div>
            </div>
        `;
    }

    renderHistoryTable(history) {
        const container = document.getElementById('historyTable');
        if (history.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="padding:40px;">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                    <p>${t('history.empty')}</p>
                    <span>${t('history.empty_hint')}</span>
                </div>
            `;
            return;
        }

        container.innerHTML = `
            <table class="history-table">
                <thead>
                    <tr>
                        <th>${t('history.col_printer')}</th>
                        <th>${t('history.col_filename')}</th>
                        <th>${t('history.col_material')}</th>
                        <th>${t('history.col_start_time')}</th>
                        <th>${t('history.col_duration')}</th>
                        <th>${t('history.col_status')}</th>
                    </tr>
                </thead>
                <tbody>
                    ${history.map(h => `
                        <tr>
                            <td>${this.escapeHtml(h.printer_name)}</td>
                            <td>${this.escapeHtml(h.file_name)}</td>
                            <td>${h.material}</td>
                            <td>${this.formatDateTime(h.started_at)}</td>
                            <td>${this.formatDuration(h.duration)}</td>
                            <td><span class="history-badge ${h.success ? 'success' : 'fail'}">${h.success ? t('misc.success') : t('toast.failed')}</span></td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }

    async exportHistory() {
        try {
            const res = await fetch('/api/history/export');
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'xploreprint_history.csv';
            a.click();
            URL.revokeObjectURL(url);
            this.showToast('History exported', 'success');
        } catch (e) {
            this.showToast('Export failed', 'error');
        }
    }

    async clearHistory() {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.clear_history')))) return;
        try {
            await fetch('/api/history/clear', { method: 'POST' });
            this.showToast(t('toast.history_cleared'), 'info');
            this.loadHistory();
        } catch (e) {
            this.showToast(t('toast.clear_failed'), 'error');
        }
    }

    // ==================== FRC Parts Library ====================

    async loadPartsLibrary() {
        try {
            const [partsRes, catsRes] = await Promise.all([
                fetch('/api/parts/library'),
                fetch('/api/parts/categories')
            ]);
            this.partsLibrary = await partsRes.json();
            const categories = await catsRes.json();
            this.renderPartsCategories(categories);
            this.renderPartsLibrary(this.partsLibrary);
        } catch (e) {
            console.error('Failed to load parts library:', e);
        }
    }

    renderPartsCategories(categories) {
        const select = document.getElementById('partsCategoryFilter');
        select.innerHTML = `<option value="">${t('parts_library.all_categories')}</option>` +
            categories.map(c => `<option value="${c}">${c}</option>`).join('');
    }

    filterPartsLibrary() {
        const category = document.getElementById('partsCategoryFilter').value;
        const parts = category ? this.partsLibrary.filter(p => p.category === category) : this.partsLibrary;
        this.renderPartsLibrary(parts);
    }

    renderPartsLibrary(parts) {
        const grid = document.getElementById('partsGrid');
        if (parts.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 19.5A2.5 2.5 0 016.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"/></svg>
                    <p>${t('parts_library.empty')}</p>
                    <button class="btn btn-primary btn-sm" onclick="manager.showPartModal()">${t('parts_library.add_first')}</button>
                </div>
            `;
            return;
        }
        grid.innerHTML = parts.map(p => `
            <div class="part-card">
                <div class="part-card-header">
                    <div class="part-card-name" onclick="manager.quickAddPart('${p.id}')" style="cursor:pointer;">${this.escapeHtml(p.name)}</div>
                    <div class="part-card-actions">
                        <button class="btn-icon" onclick="event.stopPropagation();manager.editPart('${p.id}')" title="${t('dashboard.edit')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                        </button>
                        <button class="btn-icon btn-icon-danger" onclick="event.stopPropagation();manager.deletePart('${p.id}')" title="${t('dashboard.delete')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                        </button>
                    </div>
                    <span class="part-card-category">${p.category}</span>
                </div>
                <div class="part-card-desc">${this.escapeHtml(p.description)}</div>
                <div class="part-card-meta">
                    <span>🕐 ${p.estimated_time}min</span>
                    <span>🧵 ${p.filament_grams}g</span>
                    <span>📐 ${p.infill}</span>
                    <span>🔧 ${p.recommended_material}</span>
                </div>
                <div class="part-card-notes">💡 ${this.escapeHtml(p.notes)}</div>
                ${p.files && p.files.length > 0 ? `
                <div class="part-card-files">
                    <div class="part-card-files-title">📁 Sliced Files (${p.files.length})</div>
                    ${p.files.map(f => `
                    <div class="part-file-tag" title="${this.escapeHtml(f.path)}" onclick="event.stopPropagation();manager.downloadPartFile('${p.id}', '${this._encodeFilePath(f.path)}')">
                        <span class="part-file-tag-name">${this.escapeHtml(f.filename)}</span>
                        ${f.printer_model ? `<span class="part-file-tag-model">${this.escapeHtml(f.printer_model)}</span>` : ''}
                        ${f.version ? `<span class="part-file-tag-ver">v${this.escapeHtml(f.version)}</span>` : ''}
                    </div>
                    `).join('')}
                </div>
                ` : ''}
                <button class="btn btn-sm btn-primary" style="width:100%;" onclick="manager.quickAddPart('${p.id}')">Quick Add to Queue</button>
            </div>
        `).join('');
        this._updatePartCategoryDatalist();
    }

    _updatePartCategoryDatalist() {
        const datalist = document.getElementById('partCategoryList');
        if (!datalist) return;
        const cats = new Set();
        this.partsLibrary.forEach(p => { if (p.category) cats.add(p.category); });
        datalist.innerHTML = [...cats].map(c => `<option value="${c}">`).join('');
    }

    showPartModal(partId = null) {
        document.getElementById('partModalTitle').textContent = partId ? 'Edit Part' : 'Add Part';
        document.getElementById('partSubmitBtn').textContent = partId ? 'Save Changes' : 'Add Part';
        document.getElementById('partEditId').value = partId || '';
        document.getElementById('partName').value = '';
        document.getElementById('partCategory').value = '';
        document.getElementById('partMaterial').value = 'PETG';
        document.getElementById('partDesc').value = '';
        document.getElementById('partTime').value = '30';
        document.getElementById('partGrams').value = '20';
        document.getElementById('partInfill').value = '30%';
        document.getElementById('partWalls').value = '3';
        document.getElementById('partNotes').value = '';
        this._editPartId = partId;
        this._pendingFiles = [];
        this._updatePartCategoryDatalist();
        if (partId) {
            const part = this.partsLibrary.find(p => p.id === partId);
            if (part) {
                document.getElementById('partName').value = part.name;
                document.getElementById('partCategory').value = part.category;
                document.getElementById('partMaterial').value = part.recommended_material;
                document.getElementById('partDesc').value = part.description;
                document.getElementById('partTime').value = part.estimated_time;
                document.getElementById('partGrams').value = part.filament_grams;
                document.getElementById('partInfill').value = part.infill;
                document.getElementById('partWalls').value = part.wall_loops;
                document.getElementById('partNotes').value = part.notes;
                this._renderPartFileList(part.files || []);
            }
        } else {
            this._renderPartFileList([]);
        }
        document.getElementById('partModalOverlay').style.display = 'flex';
    }

    _renderPartFileList(files) {
        const container = document.getElementById('partFileList');
        if (!container) return;
        const allFiles = [...files, ...this._pendingFiles];
        if (allFiles.length === 0) {
            container.innerHTML = '<div class="part-file-empty">No sliced files</div>';
            return;
        }
        container.innerHTML = allFiles.map((f, i) => {
            const isPending = i >= files.length;
            const path = f.path || '';
            const basename = path.split(/[/\\]/).pop() || f.filename;
            return `
            <div class="part-file-item">
                <span class="part-file-item-name">${this.escapeHtml(f.filename)}</span>
                ${f.printer_model ? `<span class="part-file-tag-model">${this.escapeHtml(f.printer_model)}</span>` : ''}
                ${f.version ? `<span class="part-file-tag-ver">v${this.escapeHtml(f.version)}</span>` : ''}
                ${isPending ? '<span class="part-file-tag-pending">Pending upload</span>' : ''}
                <button class="btn-icon btn-icon-danger" onclick="manager._removePartFile(${i}, '${this._encodeFilePath(basename)}')" title="Delete">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
            </div>
            `;
        }).join('');
    }

    _encodeFilePath(path) {
        return btoa(unescape(encodeURIComponent(path)));
    }

    triggerPartFileUpload() {
        document.getElementById('partFileInput').click();
    }

    handlePartFileUpload(e) {
        const files = Array.from(e.target.files);
        for (const file of files) {
            const ext = file.name.split('.').pop().toLowerCase();
            if (!['gcode', '3mf'].includes(ext)) {
                this.showToast(`Unsupported file type: ${file.name}`, 'error');
                continue;
            }
            this._pendingFiles.push({
                filename: file.name,
                path: '',
                printer_model: '',
                version: '',
                _file: file,
            });
        }
        this._renderPartFileList(this._getCurrentPartFiles());
        e.target.value = '';
    }

    _getCurrentPartFiles() {
        const partId = this._editPartId;
        if (partId) {
            const part = this.partsLibrary.find(p => p.id === partId);
            return part ? (part.files || []) : [];
        }
        return [];
    }

    _removePartFile(index, basename) {
        const existingFiles = this._getCurrentPartFiles();
        if (index < existingFiles.length) {
            const file = existingFiles[index];
            const path = file.path || file.filename;
            fetch(`/api/parts/library/${this._editPartId}/files/${encodeURIComponent(basename)}`, { method: 'DELETE' })
                .then(() => {
                    this.showToast('File deleted', 'info');
                    this.loadPartsLibrary().then(() => {
                        const part = this.partsLibrary.find(p => p.id === this._editPartId);
                        this._renderPartFileList(part ? (part.files || []) : []);
                    });
                })
                .catch(() => this.showToast('Delete failed', 'error'));
        } else {
            const pendingIdx = index - existingFiles.length;
            this._pendingFiles.splice(pendingIdx, 1);
            this._renderPartFileList(existingFiles);
        }
    }

    downloadPartFile(partId, encodedPath) {
        const filename = decodeURIComponent(escape(atob(encodedPath)));
        const basename = filename.split(/[/\\]/).pop();
        window.open(`/api/parts/files/${partId}/${encodeURIComponent(basename)}`, '_blank');
    }

    editPart(partId) {
        this.showPartModal(partId);
    }

    closePartModal() {
        document.getElementById('partModalOverlay').style.display = 'none';
    }

    async savePart(e) {
        e.preventDefault();
        const editId = document.getElementById('partEditId').value;
        const data = {
            name: document.getElementById('partName').value.trim(),
            category: document.getElementById('partCategory').value.trim(),
            recommended_material: document.getElementById('partMaterial').value,
            description: document.getElementById('partDesc').value.trim(),
            estimated_time: parseInt(document.getElementById('partTime').value) || 0,
            filament_grams: parseInt(document.getElementById('partGrams').value) || 0,
            infill: document.getElementById('partInfill').value,
            wall_loops: parseInt(document.getElementById('partWalls').value) || 3,
            notes: document.getElementById('partNotes').value.trim(),
        };
        if (!data.name) {
            this.showToast('Part name cannot be empty', 'error');
            return;
        }
        try {
            const method = editId ? 'PUT' : 'POST';
            const url = editId ? `/api/parts/library/${editId}` : '/api/parts/library';
            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data),
            });
            const result = await res.json();
            if (result.status === 'ok') {
                const savedPartId = result.part ? result.part.id : editId;
                if (this._pendingFiles && this._pendingFiles.length > 0) {
                    for (const pf of this._pendingFiles) {
                        const formData = new FormData();
                        formData.append('file', pf._file);
                        formData.append('printer_model', pf.printer_model);
                        formData.append('version', pf.version);
                        await fetch(`/api/parts/library/${savedPartId}/files`, {
                            method: 'POST',
                            body: formData,
                        });
                    }
                }
                this.showToast(editId ? t('toast.part_updated') : t('toast.part_added'), 'success');
                this.closePartModal();
                this.loadPartsLibrary();
            } else {
                this.showToast(result.message || t('toast.operation_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    async deletePart(partId) {
        const part = this.partsLibrary.find(p => p.id === partId);
        if (!part) return;
        if (!(await this.showConfirm(t('confirm.title_delete'), `${t('confirm.delete_part')} "${part.name}"?`))) return;
        try {
            const res = await fetch(`/api/parts/library/${partId}`, { method: 'DELETE' });
            const result = await res.json();
            if (result.status === 'ok') {
                this.showToast(t('toast.part_deleted'), 'info');
                this.loadPartsLibrary();
            } else {
                this.showToast(result.message || t('toast.delete_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    async quickAddPart(partId) {
        const part = this.partsLibrary.find(p => p.id === partId);
        if (!part) return;
        if (this.printers.length === 0) {
            this.showToast(t('parts.please_add_printer'), 'error');
            return;
        }
        try {
            const res = await fetch('/api/queue', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    printer_id: this.printers[0].id,
                    file_name: part.name,
                    material: part.recommended_material,
                    estimated_time: part.estimated_time,
                    priority: 0,
                    notes: `[FRC Parts Library] ${part.notes}`,
                    part_status: 'needed',
                })
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.showToast(`"${part.name}" ${t('parts.added_to_queue')}`, 'success');
            } else {
                this.showToast(result.message || t('toast.add_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    // ==================== Parts Status Board ====================

    async loadPartsBoard() {
        try {
            const robotId = document.getElementById('boardRobotFilter').value;
            const [boardRes, robotsRes] = await Promise.all([
                fetch('/api/parts/board' + (robotId ? `?robot_id=${robotId}` : '')),
                fetch('/api/robots')
            ]);
            const board = await boardRes.json();
            const robots = await robotsRes.json();
            this.renderBoardRobotFilter(robots);
            this.renderKanbanBoard(board);
        } catch (e) {
            console.error('Failed to load parts board:', e);
        }
    }

    renderBoardRobotFilter(robots) {
        const select = document.getElementById('boardRobotFilter');
        const currentVal = select.value;
        select.innerHTML = `<option value="">${t('parts_board.all_robots')}</option>` +
            robots.map(r => `<option value="${r.id}">${this.escapeHtml(r.name)} (${t('robot.' + r.type)})</option>`).join('');
        select.value = currentVal;
    }

    renderKanbanBoard(board) {
        const columns = { needed: [], printing: [], done: [], installed: [] };
        board.forEach(item => {
            const status = item.part_status || 'needed';
            if (columns[status]) columns[status].push(item);
        });

        const statusLabels = { needed: t('parts_board.to_print'), printing: t('parts_board.printing'), done: t('parts_board.completed'), installed: t('parts_board.installed') };
        const nextStatus = { needed: 'printing', printing: 'done', done: 'installed', installed: 'needed' };
        const nextLabel = { needed: t('parts_board.start_print'), printing: t('parts_board.mark_complete'), done: t('parts_board.mark_installed'), installed: t('parts_board.reset') };

        Object.keys(columns).forEach(status => {
            const container = document.getElementById('kanban' + status.charAt(0).toUpperCase() + status.slice(1));
            const items = columns[status];
            if (items.length === 0) {
                container.innerHTML = `<div class="kanban-empty">${t('parts_board.no_parts')}</div>`;
                return;
            }
            container.innerHTML = items.map(item => `
                <div class="kanban-card" onclick="manager.movePartStatus('${item.id}', '${nextStatus[status]}')" title="Click to move to: ${nextLabel[status]}">
                    <div class="kanban-card-name">${this.escapeHtml(item.part_name)}</div>
                    <div class="kanban-card-meta">
                        <span>${item.robot_name || t('parts_board.unassigned')} · ${item.subsystem || t('parts_board.uncategorized')}</span>
                        <span>${item.assigned_to || t('parts_board.not_assigned')}</span>
                    </div>
                </div>
            `).join('');
        });
    }

    async movePartStatus(queueId, newStatus) {
        try {
            await fetch(`/api/parts/${queueId}/status`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ part_status: newStatus })
            });
            this.loadPartsBoard();
        } catch (e) {
            this.showToast(t('toast.status_update_failed'), 'error');
        }
    }

    // ==================== Robot Management ====================

    async loadRobots() {
        try {
            const res = await fetch('/api/robots');
            return await res.json();
        } catch (e) {
            return [];
        }
    }

    async addRobotData(data) {
        try {
            const res = await fetch('/api/robots', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.showToast('Robot added successfully', 'success');
                this.renderRobotListInModal();
            } else {
                this.showToast(result.message || t('toast.add_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    async removeRobot(id) {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.delete_robot')))) return;
        try {
            await fetch(`/api/robots/${id}`, { method: 'DELETE' });
            this.showToast(t('toast.robot_deleted'), 'info');
            this.renderRobotListInModal();
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    async renderRobotListInModal() {
        const robots = await this.loadRobots();
        const container = document.getElementById('robotList');
        const typeLabels = { competition: t('robot.competition'), practice: t('robot.practice'), prototype: t('robot.prototype') };
        if (robots.length === 0) {
            container.innerHTML = `<div style="font-size:12px;color:var(--text-muted);padding:8px;">${t('robot.no_robots')}</div>`;
            return;
        }
        container.innerHTML = robots.map(r => `
            <div class="robot-list-item">
                <div>
                    <span class="badge ${r.type}">${typeLabels[r.type] || r.type}</span>
                    <span>${this.escapeHtml(r.name)} (${r.year})</span>
                </div>
                <button class="btn btn-sm btn-outline btn-danger" onclick="manager.removeRobot('${r.id}')">${t('dashboard.delete')}</button>
            </div>
        `).join('');
    }

    async populateRobotSelects() {
        const robots = await this.loadRobots();
        const selects = ['queueRobotId', 'queueSubsystem'];
        const typeLabels = { competition: t('robot.competition'), practice: t('robot.practice'), prototype: t('robot.prototype') };

        const robotSelect = document.getElementById('queueRobotId');
        if (robotSelect) {
            robotSelect.innerHTML = `<option value="">${t('queue.not_assigned')}</option>` +
                robots.map(r => `<option value="${r.id}">${this.escapeHtml(r.name)} (${typeLabels[r.type] || r.type})</option>`).join('');
        }
    }

    // ==================== Competition Management ====================

    async loadCompetitions() {
        try {
            const res = await fetch('/api/competitions');
            const competitions = await res.json();
            this.renderCompetitions(competitions);
        } catch (e) {
            console.error('Failed to load competitions:', e);
        }
    }

    renderCompetitions(competitions) {
        const grid = document.getElementById('competitionGrid');
        if (competitions.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                    <p>${t('competition.none')}</p>
                    <span>${t('competition.none_hint')}</span>
                </div>
            `;
            return;
        }
        grid.innerHTML = competitions.map(c => {
            let countdownHTML = '';
            let cardClass = '';
            if (c.days_until === null || c.days_until === undefined) {
                countdownHTML = `<div class="competition-countdown" style="background:var(--bg-tertiary);color:var(--text-muted);">📋 ${t('competition.date_tbd')}</div>`;
            } else if (c.days_until < 0) {
                countdownHTML = `<div class="competition-countdown past">✅ ${t('competition.ended')}</div>`;
            } else if (c.days_until === 0) {
                countdownHTML = `<div class="competition-countdown urgent">🔥 ${t('competition.today')}</div>`;
                cardClass = 'urgent';
            } else if (c.days_until <= 3) {
                countdownHTML = `<div class="competition-countdown urgent">⏰ ${t('competition.days_left_urgent', c.days_until)}</div>`;
                cardClass = 'urgent';
            } else {
                countdownHTML = `<div class="competition-countdown days">📅 ${t('competition.days_left', c.days_until)}</div>`;
            }
            let progressHTML = '';
            if (c.task_total > 0) {
                const pct = Math.round((c.task_done / c.task_total) * 100);
                const cls = pct === 100 ? ' complete' : '';
                progressHTML = `<div class="comp-card-progress">
                    <div class="comp-card-progress-bar"><div class="comp-card-progress-fill${cls}" style="width:${pct}%"></div></div>
                    <span class="comp-card-progress-text">${t('comp.progress', c.task_done, c.task_total)}</span>
                </div>`;
            }
            return `
                <div class="competition-card ${cardClass}" onclick="manager.loadCompetitionDetail('${c.id}')">
                    <div class="competition-name">${this.escapeHtml(c.name)}</div>
                    <div class="competition-meta">
                        ${c.location ? '📍 ' + this.escapeHtml(c.location) + ' · ' : ''}
                        ${c.start_date ? c.start_date : t('competition.date_tbd')}
                        ${c.end_date ? ' → ' + c.end_date : ''}
                    </div>
                    ${countdownHTML}
                    ${c.notes ? `<div style="font-size:12px;color:var(--text-muted);margin-bottom:12px;">${this.escapeHtml(c.notes)}</div>` : ''}
                    ${progressHTML}
                    <div class="competition-actions">
                        <button class="btn btn-sm btn-outline btn-danger" onclick="event.stopPropagation();manager.removeCompetition('${c.id}')">${t('dashboard.delete')}</button>
                    </div>
                </div>
            `;
        }).join('');
    }

    async addCompetitionData(data) {
        try {
            const res = await fetch('/api/competitions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.showToast(t('toast.competition_added'), 'success');
                closeCompetitionModal();
                this.loadCompetitions();
            } else {
                this.showToast(result.message || t('toast.add_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.network_error'), 'error');
        }
    }

    async removeCompetition(id) {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.delete_competition')))) return;
        try {
            await fetch(`/api/competitions/${id}`, { method: 'DELETE' });
            this.showToast(t('toast.competition_deleted'), 'info');
            this.closeCompDetail();
            this.loadCompetitions();
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    // ── Competition Detail ──

    async loadCompetitionDetail(compId) {
        try {
            const [detailRes, robotsRes] = await Promise.all([
                fetch(`/api/competitions/${compId}`),
                fetch('/api/robots')
            ]);
            const data = await detailRes.json();
            if (data.status === 'error') return;
            this._compDetailData = data;
            this._compDetailId = compId;
            this.robots = await robotsRes.json();
            this.renderCompDetail(data);
        } catch (e) {
            console.error('Failed to load competition detail:', e);
        }
    }

    renderCompDetail(data) {
        document.getElementById('compListView').style.display = 'none';
        document.getElementById('compDetailView').style.display = '';
        document.getElementById('compDetailTitle').textContent = data.name;
        // Show TBA sync button only for TBA-imported events
        const syncBtn = document.getElementById('compTBASyncBtn');
        if (syncBtn) {
            const isTBA = (data.notes || '').startsWith('tba:');
            syncBtn.style.display = isTBA ? '' : 'none';
        }
        // Reset to overview tab
        this.switchCompTab('overview');
        // Render all tab contents
        this._renderCompOverview(data);
        this._renderCompChecklist(data);
        this._renderCompTeam(data);
        this._renderCompTimeline(data);
        this._renderCompArchive(data);
        // Bind tab clicks
        document.querySelectorAll('#compTabs .comp-tab').forEach(tab => {
            tab.onclick = () => this.switchCompTab(tab.dataset.tab);
        });
    }

    switchCompTab(tabName) {
        document.querySelectorAll('#compTabs .comp-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
        document.querySelectorAll('.comp-tab-pane').forEach(p => p.classList.remove('active'));
        const pane = document.getElementById('compTab' + tabName.charAt(0).toUpperCase() + tabName.slice(1));
        if (pane) pane.classList.add('active');
    }

    closeCompDetail() {
        this._compDetailData = null;
        this._compDetailId = null;
        document.getElementById('compDetailView').style.display = 'none';
        document.getElementById('compListView').style.display = '';
    }

    _renderCompOverview(data) {
        const pane = document.getElementById('compTabOverview');
        const dateStr = data.start_date ? (data.start_date + (data.end_date ? ' \u2192 ' + data.end_date : '')) : t('competition.date_tbd');
        const done = data.task_done || 0;
        const total = data.task_total || 0;
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        // Robot tags
        const robots = this.robots || [];
        const linkedRobotIds = data.robot_ids || [];
        const linkedRobots = linkedRobotIds.map(rid => robots.find(r => r.id === rid)).filter(Boolean);
        const robotTagsHTML = linkedRobots.length > 0
            ? linkedRobots.map(r => `<span class="comp-robot-tag">${this.escapeHtml(r.name)} <span class="comp-robot-tag-remove" onclick="event.stopPropagation();manager.unlinkRobot('${data.id}','${r.id}')">&times;</span></span>`).join('')
            : `<span style="color:var(--text-muted);font-size:13px;">${t('comp.overview_no_robots')}</span>`;
        // Unlinked robots for selector
        const unlinkedRobots = robots.filter(r => !linkedRobotIds.includes(r.id));
        const robotSelectorHTML = unlinkedRobots.length > 0
            ? `<div id="compRobotSelector" style="display:none;margin-top:10px;">
                <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
                    ${unlinkedRobots.map(r => `<label class="comp-robot-option"><input type="checkbox" value="${r.id}"> ${this.escapeHtml(r.name)}</label>`).join('')}
                </div>
                <button class="btn btn-sm btn-primary" onclick="manager.saveLinkedRobots('${data.id}')">${t('comp.link_robots_save')}</button>
                <button class="btn btn-sm btn-outline" onclick="document.getElementById('compRobotSelector').style.display='none'">${t('modal.cancel')}</button>
               </div>`
            : '';
        const linkBtnHTML = robots.length > 0
            ? `<button class="btn btn-sm btn-outline" onclick="document.getElementById('compRobotSelector').style.display=document.getElementById('compRobotSelector').style.display==='none'?'':'none'" style="margin-top:8px;">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                ${t('comp.overview_select_robots')}
               </button>`
            : '';
        pane.innerHTML = `
            <div class="comp-overview-grid">
                <div class="comp-overview-card">
                    <h4>${t('comp.overview_info')}</h4>
                    <div class="comp-overview-row">
                        <span class="comp-overview-label">${t('comp.overview_dates')}</span>
                        <span class="comp-overview-value">${dateStr}</span>
                    </div>
                    <div class="comp-overview-row">
                        <span class="comp-overview-label">${t('comp.overview_location')}</span>
                        <span class="comp-overview-value">${data.location || t('comp.overview_none')}</span>
                    </div>
                    <div class="comp-overview-row">
                        <span class="comp-overview-label">${t('comp.overview_notes')}</span>
                        <span class="comp-overview-value">${data.notes || t('comp.overview_none')}</span>
                    </div>
                </div>
                <div class="comp-overview-card">
                    <h4>${t('comp.overview_progress')}</h4>
                    <div class="comp-progress-ring">
                        <svg width="64" height="64" viewBox="0 0 64 64">
                            <circle cx="32" cy="32" r="28" fill="none" stroke="var(--bg-tertiary)" stroke-width="5"/>
                            <circle cx="32" cy="32" r="28" fill="none" stroke="${pct === 100 ? 'var(--green)' : 'var(--accent-blue)'}" stroke-width="5"
                                stroke-dasharray="${2 * Math.PI * 28}" stroke-dashoffset="${2 * Math.PI * 28 * (1 - pct / 100)}"
                                stroke-linecap="round" transform="rotate(-90 32 32)" style="transition:stroke-dashoffset 0.5s ease"/>
                            <text x="32" y="36" text-anchor="middle" fill="var(--text-primary)" font-size="14" font-weight="700">${pct}%</text>
                        </svg>
                        <div class="comp-progress-info">
                            <div class="comp-progress-label">${total > 0 ? t('comp.overview_tasks_done', done, total) : t('comp.overview_no_tasks')}</div>
                            <div class="comp-progress-sublabel">${total > 0 ? t('comp.tasks_remaining', total - done) : ''}</div>
                        </div>
                    </div>
                </div>
                <div class="comp-overview-card">
                    <h4>${t('comp.overview_linked_robots')}</h4>
                    <div class="comp-robot-tags">${robotTagsHTML}</div>
                    ${linkBtnHTML}
                    ${robotSelectorHTML}
                </div>
            </div>
        `;
    }

    _renderCompChecklist(data) {
        const pane = document.getElementById('compTabChecklist');
        const tasks = data.tasks || [];
        let tasksHTML = '';
        if (tasks.length === 0) {
            tasksHTML = `<div class="comp-empty-state">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/></svg>
                <p>${t('comp.checklist_no_tasks')}</p>
                <span>${t('comp.checklist_no_tasks_hint')}</span>
            </div>`;
        } else {
            const priorityLabels = [t('comp.priority_normal'), t('comp.priority_high'), t('comp.priority_urgent')];
            const priorityClasses = ['normal', 'high', 'urgent'];
            const statusLabels = { needed: t('comp.checklist_status_needed'), printing: t('comp.checklist_status_printing'), done: t('comp.checklist_status_done') };
            tasksHTML = '<div class="comp-task-list">' + tasks.map(task => {
                const pIdx = Math.min(task.priority || 0, 2);
                return `<div class="comp-task-item">
                    <div class="comp-task-status ${task.status}" onclick="manager.cycleCompTaskStatus('${data.id}','${task.id}')" title="${statusLabels[task.status] || task.status}"></div>
                    <div class="comp-task-info">
                        <div class="comp-task-name">${this.escapeHtml(task.name)}</div>
                        <div class="comp-task-meta">
                            ${task.part_name ? '<span>' + this.escapeHtml(task.part_name) + '</span>' : ''}
                            ${task.subsystem ? '<span>' + this.escapeHtml(task.subsystem) + '</span>' : ''}
                            ${task.estimated_time ? '<span>' + t('comp.checklist_minutes', task.estimated_time) + '</span>' : ''}
                        </div>
                    </div>
                    <span class="comp-task-priority ${priorityClasses[pIdx]}">${priorityLabels[pIdx]}</span>
                    <div class="comp-task-actions">
                        <button class="btn btn-sm btn-outline btn-danger" onclick="manager.deleteCompTask('${data.id}','${task.id}')" style="padding:4px 8px;">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                        </button>
                    </div>
                </div>`;
            }).join('') + '</div>';
        }
        pane.innerHTML = `
            <div class="comp-checklist-header">
                <h3>${t('comp.checklist_title')}</h3>
                <button class="btn btn-primary btn-sm" onclick="manager.toggleCompTaskForm()">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    ${t('comp.checklist_add')}
                </button>
            </div>
            <div id="compTaskFormWrap" style="display:none">
                <div class="comp-task-form">
                    <div class="form-group">
                        <label>${t('comp.checklist_task_name')}</label>
                        <input type="text" class="form-input" id="compTaskName" placeholder="${t('comp.task_name_placeholder')}">
                    </div>
                    <div class="form-group">
                        <label>${t('comp.checklist_part_name')}</label>
                        <input type="text" class="form-input" id="compTaskPart" placeholder="${t('comp.task_part_placeholder')}">
                    </div>
                    <div class="form-group">
                        <label>${t('comp.checklist_subsystem')}</label>
                        <select class="form-input" id="compTaskSubsystem">
                            <option value="">--</option>
                            ${['Drivetrain','Intake','Shooter','Climber','Elevator','Arm','Bumper','Electronics','Pneumatics','Structure','Other'].map(s => `<option value="${s}">${s}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>${t('comp.checklist_priority')}</label>
                        <select class="form-input" id="compTaskPriority">
                            <option value="0">${t('comp.priority_normal')}</option>
                            <option value="1">${t('comp.priority_high')}</option>
                            <option value="2">${t('comp.priority_urgent')}</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label>${t('comp.checklist_est_time')}</label>
                        <input type="number" class="form-input" id="compTaskTime" value="0" min="0">
                    </div>
                    <div class="form-group" style="display:flex;align-items:flex-end;gap:8px;">
                        <button class="btn btn-primary" onclick="manager.addCompTask('${data.id}')">${t('comp.checklist_add')}</button>
                        <button class="btn btn-outline" onclick="manager.toggleCompTaskForm()">${t('modal.cancel')}</button>
                    </div>
                </div>
            </div>
            ${tasksHTML}
        `;
    }

    _renderCompTeam(data) {
        const pane = document.getElementById('compTabTeam');
        const assignments = data.assignments || [];
        const roleLabels = {
            driver: t('comp.role_driver'), operator: t('comp.role_operator'),
            strategist: t('comp.role_strategist'), mechanic: t('comp.role_mechanic'),
            pit_crew: t('comp.role_pit_crew'), coach: t('comp.role_coach'), lead: t('comp.role_lead')
        };
        let membersHTML = '';
        if (assignments.length === 0) {
            membersHTML = `<div class="comp-empty-state">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>
                <p>${t('comp.team_no_members')}</p>
                <span>${t('comp.team_no_members_hint')}</span>
            </div>`;
        } else {
            membersHTML = '<div class="comp-team-grid">' + assignments.map(a => {
                const initials = a.member_name ? a.member_name.charAt(0).toUpperCase() : '?';
                return `<div class="comp-assignment-card">
                    <div class="comp-assignment-avatar">${initials}</div>
                    <div class="comp-assignment-info">
                        <div class="comp-assignment-name">${this.escapeHtml(a.member_name)}</div>
                        <div class="comp-assignment-role"><span class="badge">${roleLabels[a.role] || a.role || '--'}</span></div>
                    </div>
                    <button class="btn btn-sm btn-outline btn-danger" onclick="manager.deleteCompAssignment('${data.id}','${a.id}')" style="padding:4px 8px;">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                </div>`;
            }).join('') + '</div>';
        }
        pane.innerHTML = `
            <div class="comp-team-header">
                <h3>${t('comp.team_title')}</h3>
                <button class="btn btn-primary btn-sm" onclick="manager.toggleCompTeamForm()">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    ${t('comp.team_add')}
                </button>
            </div>
            <div id="compTeamFormWrap" style="display:none">
                <div class="comp-team-form">
                    <div class="form-group">
                        <label>${t('comp.team_member')}</label>
                        <input type="text" class="form-input" id="compTeamMember" placeholder="${t('comp.team_member')}">
                    </div>
                    <div class="form-group">
                        <label>${t('comp.team_role')}</label>
                        <select class="form-input" id="compTeamRole">
                            ${Object.entries(roleLabels).map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group" style="flex:0;">
                        <label>&nbsp;</label>
                        <div style="display:flex;gap:8px;">
                            <button class="btn btn-primary" onclick="manager.addCompAssignment('${data.id}')">${t('comp.team_add')}</button>
                            <button class="btn btn-outline" onclick="manager.toggleCompTeamForm()">${t('modal.cancel')}</button>
                        </div>
                    </div>
                </div>
            </div>
            ${membersHTML}
        `;
    }

    _renderCompTimeline(data) {
        const pane = document.getElementById('compTabTimeline');
        const events = data.timeline || [];
        const typeLabels = {
            prep: t('comp.type_prep'), match: t('comp.type_match'),
            post: t('comp.type_post'), milestone: t('comp.type_milestone')
        };
        let timelineHTML = '';
        if (events.length === 0) {
            timelineHTML = `<div class="comp-empty-state">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                <p>${t('comp.timeline_no_events')}</p>
                <span>${t('comp.timeline_no_events_hint')}</span>
            </div>`;
        } else {
            timelineHTML = '<div class="comp-timeline">' + events.map(ev => {
                return `<div class="comp-timeline-item">
                    <div class="comp-timeline-dot ${ev.event_type || 'prep'}"></div>
                    <div class="comp-timeline-date">${ev.date || ''}<span class="comp-timeline-type">${typeLabels[ev.event_type] || ev.event_type}</span></div>
                    <div class="comp-timeline-title">${this.escapeHtml(ev.title)}</div>
                    ${ev.description ? `<div class="comp-timeline-desc">${this.escapeHtml(ev.description)}</div>` : ''}
                    <div class="comp-timeline-actions">
                        <button class="btn btn-sm btn-outline btn-danger" onclick="manager.deleteCompTimelineEvent('${data.id}','${ev.id}')" style="padding:2px 6px;">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                        </button>
                    </div>
                </div>`;
            }).join('') + '</div>';
        }
        pane.innerHTML = `
            <div class="comp-timeline-header">
                <h3>${t('comp.timeline_title')}</h3>
                <button class="btn btn-primary btn-sm" onclick="manager.toggleCompTimelineForm()">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    ${t('comp.timeline_add')}
                </button>
            </div>
            <div id="compTimelineFormWrap" style="display:none">
                <div class="comp-timeline-form">
                    <div class="form-group">
                        <label>${t('comp.timeline_date')}</label>
                        <input type="date" class="form-input" id="compTimelineDate">
                    </div>
                    <div class="form-group">
                        <label>${t('comp.timeline_event_title')}</label>
                        <input type="text" class="form-input" id="compTimelineTitle" placeholder="${t('comp.timeline_title_placeholder')}">
                    </div>
                    <div class="form-group">
                        <label>${t('comp.timeline_type')}</label>
                        <select class="form-input" id="compTimelineType">
                            ${Object.entries(typeLabels).map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group full-width">
                        <label>${t('comp.timeline_desc')}</label>
                        <input type="text" class="form-input" id="compTimelineDesc" placeholder="${t('comp.timeline_desc')}">
                    </div>
                    <div class="form-group full-width" style="display:flex;gap:8px;">
                        <button class="btn btn-primary" onclick="manager.addCompTimelineEvent('${data.id}')">${t('comp.timeline_add')}</button>
                        <button class="btn btn-outline" onclick="manager.toggleCompTimelineForm()">${t('modal.cancel')}</button>
                    </div>
                </div>
            </div>
            ${timelineHTML}
        `;
    }

    _renderCompArchive(data) {
        const pane = document.getElementById('compTabArchive');
        const rec = data.record || {};
        const isTBA = (data.notes || '').startsWith('tba:');
        const syncedAt = rec.tba_synced_at;
        const syncStatusHTML = syncedAt
            ? `<span class="comp-sync-status synced">\u2713 ${t('tba.last_synced', new Date(syncedAt).toLocaleString())}</span>`
            : `<span class="comp-sync-status never">${t('tba.never_synced')}</span>`;
        // Qualification record
        const qualW = rec.wins || 0, qualL = rec.losses || 0, qualT = rec.ties || 0;
        const hasQualRecord = qualW + qualL + qualT > 0;
        // Playoff record
        const poW = rec.playoff_wins || 0, poL = rec.playoff_losses || 0, poT = rec.playoff_ties || 0;
        const hasPlayoffRecord = poW + poL + poT > 0;
        // Build TBA synced data section
        let tbaSectionHTML = '';
        if (isTBA) {
            tbaSectionHTML = `
                <div class="comp-archive-tba-section">
                    <div class="comp-archive-tba-header">
                        <div style="display:flex;align-items:center;gap:8px;">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/></svg>
                            <h4 style="margin:0;">${t('comp.archive_tba_synced')}</h4>
                        </div>
                        ${syncStatusHTML}
                    </div>
                    <div class="comp-archive-tba-grid">
                        <div class="comp-archive-tba-card">
                            <div class="comp-archive-tba-card-title">${t('comp.archive_qual_record')}</div>
                            ${hasQualRecord ? `
                                <div class="comp-archive-wlt">
                                    <span class="wlt-w">${qualW}</span>-<span class="wlt-l">${qualL}</span>-<span class="wlt-t">${qualT}</span>
                                </div>
                                ${rec.qual_rank ? `<div class="comp-archive-tba-sub">${t('comp.archive_ranking_position')}: #${rec.qual_rank}</div>` : ''}
                            ` : `<div class="comp-archive-tba-empty">--</div>`}
                        </div>
                        <div class="comp-archive-tba-card">
                            <div class="comp-archive-tba-card-title">${t('comp.archive_playoff_record')}</div>
                            ${hasPlayoffRecord ? `
                                <div class="comp-archive-wlt">
                                    <span class="wlt-w">${poW}</span>-<span class="wlt-l">${poL}</span>-<span class="wlt-t">${poT}</span>
                                </div>
                                ${rec.playoff_level ? `<div class="comp-archive-tba-sub">${this.escapeHtml(rec.playoff_level)}</div>` : ''}
                            ` : `<div class="comp-archive-tba-empty">--</div>`}
                        </div>
                        <div class="comp-archive-tba-card">
                            <div class="comp-archive-tba-card-title">${t('comp.archive_opr')}</div>
                            ${rec.ccwm ? `<div class="comp-archive-tba-value">${Number(rec.ccwm).toFixed(2)}</div>` : `<div class="comp-archive-tba-empty">--</div>`}
                        </div>
                        <div class="comp-archive-tba-card">
                            <div class="comp-archive-tba-card-title">${t('comp.archive_alliance')}</div>
                            ${rec.alliance_number ? `<div class="comp-archive-tba-value">${rec.alliance_pick === 0 ? t('comp.archive_alliance_captain', rec.alliance_number) : t('comp.archive_alliance_detail', rec.alliance_number, rec.alliance_pick)}</div>` : `<div class="comp-archive-tba-empty">--</div>`}
                        </div>
                    </div>
                    ${rec.matches_played ? `<div class="comp-archive-tba-footer">${t('comp.archive_matches_played')}: ${rec.matches_played}${rec.dq ? ' | DQ: ' + rec.dq : ''}</div>` : ''}
                </div>
            `;
        }
        pane.innerHTML = `
            <div class="comp-archive-form">
                ${tbaSectionHTML}
                <div class="comp-archive-manual-section">
                    <h4 style="margin:0 0 12px 0;color:var(--text-secondary);font-size:13px;text-transform:uppercase;letter-spacing:0.5px;">${isTBA ? t('comp.archive_manual') : t('comp.archive_title')}</h4>
                    <div class="comp-archive-stats">
                        <div class="comp-archive-stat wins">
                            <div class="comp-archive-stat-value">${rec.wins || 0}</div>
                            <div class="comp-archive-stat-label">${t('comp.archive_wins')}</div>
                        </div>
                        <div class="comp-archive-stat losses">
                            <div class="comp-archive-stat-value">${rec.losses || 0}</div>
                            <div class="comp-archive-stat-label">${t('comp.archive_losses')}</div>
                        </div>
                        <div class="comp-archive-stat ties">
                            <div class="comp-archive-stat-value">${rec.ties || 0}</div>
                            <div class="comp-archive-stat-label">${t('comp.archive_ties')}</div>
                        </div>
                    </div>
                    ${rec.ranking ? `<div class="comp-archive-ranking-display">${this.escapeHtml(rec.ranking)}</div>` : ''}
                    ${rec.awards ? `<div class="comp-archive-awards-display"><strong>${t('comp.archive_awards')}:</strong> ${this.escapeHtml(rec.awards)}</div>` : ''}
                    <div class="form-group">
                        <label>${t('comp.archive_summary')}</label>
                        <textarea id="compArchiveSummary" placeholder="${t('comp.archive_summary_placeholder')}">${this.escapeHtml(rec.summary || '')}</textarea>
                    </div>
                    <div class="form-group">
                        <label>${t('comp.archive_ranking')}</label>
                        <input type="text" class="form-input" id="compArchiveRanking" value="${this.escapeHtml(rec.ranking || '')}" placeholder="${t('comp.archive_ranking_placeholder')}">
                    </div>
                    <div style="display:flex;gap:12px;">
                        <div class="form-group" style="flex:1;">
                            <label>${t('comp.archive_wins')}</label>
                            <input type="number" class="form-input" id="compArchiveWinsInput" value="${rec.wins || 0}" min="0">
                        </div>
                        <div class="form-group" style="flex:1;">
                            <label>${t('comp.archive_losses')}</label>
                            <input type="number" class="form-input" id="compArchiveLossesInput" value="${rec.losses || 0}" min="0">
                        </div>
                    </div>
                    <div class="form-group">
                        <label>${t('comp.archive_awards')}</label>
                        <input type="text" class="form-input" id="compArchiveAwards" value="${this.escapeHtml(rec.awards || '')}" placeholder="${t('comp.archive_awards_placeholder')}">
                    </div>
                    <button class="btn btn-primary" onclick="manager.saveCompRecord('${data.id}')">${t('comp.archive_save')}</button>
                </div>
            </div>
        `;
    }

    // ── Competition Sub-resource Actions ──

    toggleCompTaskForm() {
        const wrap = document.getElementById('compTaskFormWrap');
        wrap.style.display = wrap.style.display === 'none' ? '' : 'none';
    }

    toggleCompTeamForm() {
        const wrap = document.getElementById('compTeamFormWrap');
        wrap.style.display = wrap.style.display === 'none' ? '' : 'none';
    }

    toggleCompTimelineForm() {
        const wrap = document.getElementById('compTimelineFormWrap');
        wrap.style.display = wrap.style.display === 'none' ? '' : 'none';
    }

    async addCompTask(compId) {
        const name = document.getElementById('compTaskName').value.trim();
        if (!name) return;
        const taskData = {
            name,
            part_name: document.getElementById('compTaskPart').value.trim(),
            subsystem: document.getElementById('compTaskSubsystem').value,
            priority: parseInt(document.getElementById('compTaskPriority').value) || 0,
            estimated_time: parseInt(document.getElementById('compTaskTime').value) || 0,
        };
        try {
            await fetch(`/api/competitions/${compId}/tasks`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(taskData)
            });
            this.loadCompetitionDetail(compId);
            this.loadCompetitions();
        } catch (e) { this.showToast(t('toast.operation_failed'), 'error'); }
    }

    async cycleCompTaskStatus(compId, taskId) {
        const cycle = { needed: 'printing', printing: 'done', done: 'needed' };
        const task = (this._compDetailData.tasks || []).find(t => t.id === taskId);
        if (!task) return;
        const newStatus = cycle[task.status] || 'needed';
        try {
            await fetch(`/api/competitions/${compId}/tasks/${taskId}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: newStatus })
            });
            this.loadCompetitionDetail(compId);
            this.loadCompetitions();
        } catch (e) { this.showToast(t('toast.operation_failed'), 'error'); }
    }

    async deleteCompTask(compId, taskId) {
        try {
            await fetch(`/api/competitions/${compId}/tasks/${taskId}`, { method: 'DELETE' });
            this.loadCompetitionDetail(compId);
            this.loadCompetitions();
        } catch (e) { this.showToast(t('toast.delete_failed'), 'error'); }
    }

    async addCompAssignment(compId) {
        const memberName = document.getElementById('compTeamMember').value.trim();
        if (!memberName) return;
        const data = {
            member_name: memberName,
            role: document.getElementById('compTeamRole').value,
        };
        try {
            await fetch(`/api/competitions/${compId}/assignments`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            this.loadCompetitionDetail(compId);
        } catch (e) { this.showToast(t('toast.operation_failed'), 'error'); }
    }

    async deleteCompAssignment(compId, assignmentId) {
        try {
            await fetch(`/api/competitions/${compId}/assignments/${assignmentId}`, { method: 'DELETE' });
            this.loadCompetitionDetail(compId);
        } catch (e) { this.showToast(t('toast.delete_failed'), 'error'); }
    }

    async addCompTimelineEvent(compId) {
        const title = document.getElementById('compTimelineTitle').value.trim();
        if (!title) return;
        const data = {
            date: document.getElementById('compTimelineDate').value,
            title,
            description: document.getElementById('compTimelineDesc').value.trim(),
            event_type: document.getElementById('compTimelineType').value,
        };
        try {
            await fetch(`/api/competitions/${compId}/timeline`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            this.loadCompetitionDetail(compId);
        } catch (e) { this.showToast(t('toast.operation_failed'), 'error'); }
    }

    async deleteCompTimelineEvent(compId, eventId) {
        try {
            await fetch(`/api/competitions/${compId}/timeline/${eventId}`, { method: 'DELETE' });
            this.loadCompetitionDetail(compId);
        } catch (e) { this.showToast(t('toast.delete_failed'), 'error'); }
    }

    async saveLinkedRobots(compId) {
        const checkboxes = document.querySelectorAll('#compRobotSelector input[type=checkbox]:checked');
        const newIds = Array.from(checkboxes).map(cb => cb.value);
        // Merge: keep already-linked + add newly selected
        const allIds = [...new Set([...(this._compDetailData.robot_ids || []), ...newIds])];
        try {
            await fetch(`/api/competitions/${compId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ robot_ids: allIds })
            });
            this.loadCompetitionDetail(compId);
        } catch (e) { this.showToast(t('toast.operation_failed'), 'error'); }
    }

    async unlinkRobot(compId, robotId) {
        const currentIds = (this._compDetailData.robot_ids || []).filter(id => id !== robotId);
        try {
            await fetch(`/api/competitions/${compId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ robot_ids: currentIds })
            });
            this.loadCompetitionDetail(compId);
        } catch (e) { this.showToast(t('toast.operation_failed'), 'error'); }
    }

    async saveCompRecord(compId) {
        const data = {
            summary: document.getElementById('compArchiveSummary').value,
            ranking: document.getElementById('compArchiveRanking').value,
            wins: parseInt(document.getElementById('compArchiveWinsInput').value) || 0,
            losses: parseInt(document.getElementById('compArchiveLossesInput').value) || 0,
            awards: document.getElementById('compArchiveAwards').value,
        };
        try {
            await fetch(`/api/competitions/${compId}/record`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            this.showToast(t('comp.archive_saved'), 'success');
            this.loadCompetitionDetail(compId);
        } catch (e) { this.showToast(t('toast.operation_failed'), 'error'); }
    }

    editCompetition() {
        if (!this._compDetailData) return;
        const d = this._compDetailData;
        document.getElementById('compName').value = d.name;
        document.getElementById('compStartDate').value = d.start_date || '';
        document.getElementById('compEndDate').value = d.end_date || '';
        document.getElementById('compLocation').value = d.location || '';
        document.getElementById('compNotes').value = d.notes || '';
        // Override form to update instead of add
        const form = document.getElementById('competitionForm');
        form.dataset.editId = d.id;
        showCompetitionModal();
    }

    async syncTBAData() {
        if (!this._compDetailId) return;
        const compId = this._compDetailId;
        const btn = document.getElementById('compTBASyncBtn');
        if (btn) {
            btn.disabled = true;
            btn.querySelector('span').textContent = t('tba.syncing');
        }
        try {
            const res = await fetch(`/api/competitions/${compId}/tba/sync`, { method: 'POST' });
            const result = await res.json();
            if (res.ok && result.status === 'ok') {
                this.showToast(t('tba.sync_success'), 'success');
                this.loadCompetitionDetail(compId);
            } else {
                const msg = result.message || t('tba.sync_failed');
                this.showToast(msg, 'error');
            }
        } catch (e) {
            this.showToast(t('tba.sync_failed'), 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.querySelector('span').textContent = t('tba.sync_btn');
            }
        }
    }

    // ==================== TBA (The Blue Alliance) ====================

    async loadTBAConfigUI() {
        try {
            const res = await fetch('/api/tba/config');
            const cfg = await res.json();
            const input = document.getElementById('tbaApiKeyInput');
            if (input && cfg.has_key) {
                input.placeholder = cfg.key_preview || '••••••••';
            }
        } catch (e) { /* silent */ }
    }

    async saveTBAConfig() {
        const apiKey = document.getElementById('tbaApiKeyInput').value.trim();
        try {
            const res = await fetch('/api/tba/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ api_key: apiKey })
            });
            if (res.ok) {
                this.showToast(t('tba.api_key_saved'), 'success');
            } else {
                this.showToast(t('toast.operation_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.operation_failed'), 'error');
        }
    }

    async openTBAImport() {
        // Check if API key is configured
        try {
            const cfgRes = await fetch('/api/tba/config');
            const cfg = await cfgRes.json();
            if (!cfg.has_key) {
                this.showToast(t('tba.key_required'), 'warning');
                this.switchView('settings');
                return;
            }
        } catch (e) {
            this.showToast(t('tba.fetch_failed'), 'error');
            return;
        }
        // Populate year selector
        const yearSel = document.getElementById('tbaYearSelect');
        const curYear = new Date().getFullYear();
        yearSel.innerHTML = '';
        for (let y = curYear + 1; y >= 2020; y--) {
            const opt = document.createElement('option');
            opt.value = y;
            opt.textContent = y;
            if (y === curYear) opt.selected = true;
            yearSel.appendChild(opt);
        }
        document.getElementById('tbaImportModal').classList.add('active');
        this.loadTBAEvents(curYear);
    }

    closeTBAImport() {
        document.getElementById('tbaImportModal').classList.remove('active');
    }

    async loadTBAEvents(year) {
        const listEl = document.getElementById('tbaEventsList');
        listEl.innerHTML = `<div class="tba-loading">${t('tba.loading')}</div>`;
        try {
            const res = await fetch(`/api/tba/events?year=${year}`);
            if (!res.ok) {
                const err = await res.json();
                if (res.status === 401) {
                    listEl.innerHTML = `<div class="tba-error">${t('tba.invalid_key')}</div>`;
                } else {
                    listEl.innerHTML = `<div class="tba-error">${err.message || t('tba.fetch_failed')}</div>`;
                }
                return;
            }
            const events = await res.json();
            if (events.length === 0) {
                listEl.innerHTML = `<div class="tba-empty">${t('tba.no_events')}</div>`;
                return;
            }
            listEl.innerHTML = events.map(ev => {
                const key = ev.key || '';
                const name = ev.short_name || ev.name || key;
                const startDate = ev.start_date || '';
                const endDate = ev.end_date || '';
                const dateStr = startDate + (endDate ? ' \u2192 ' + endDate : '');
                const loc = [ev.city, ev.state_prov, ev.country].filter(Boolean).join(', ');
                const imported = ev.already_imported;
                return `
                    <div class="tba-event-item ${imported ? 'imported' : ''}">
                        <div class="tba-event-info">
                            <div class="tba-event-name">${this.escapeHtml(name)}</div>
                            <div class="tba-event-meta">
                                <span>\ud83d\udcc5 ${this.escapeHtml(dateStr)}</span>
                                <span>\ud83d\udccd ${this.escapeHtml(loc)}</span>
                            </div>
                        </div>
                        ${imported
                            ? `<span class="tba-event-badge">${t('tba.already_imported')}</span>`
                            : `<button class="btn btn-sm btn-primary" onclick="manager.importTBAEvent('${key}')">${t('tba.import_event')}</button>`
                        }
                    </div>
                `;
            }).join('');
        } catch (e) {
            listEl.innerHTML = `<div class="tba-error">${t('tba.fetch_failed')}</div>`;
        }
    }

    async importTBAEvent(eventKey) {
        try {
            const res = await fetch('/api/tba/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ event_key: eventKey })
            });
            if (res.ok) {
                this.showToast(t('tba.import_success'), 'success');
                // Refresh the events list
                const year = document.getElementById('tbaYearSelect').value;
                this.loadTBAEvents(year);
                // Also refresh competitions list
                this.loadCompetitions();
            } else {
                const err = await res.json();
                this.showToast(err.message || t('tba.import_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('tba.import_failed'), 'error');
        }
    }

    // ==================== General Utilities ====================

    getStatusText(status) {
        const map = {
            'online': t('status.online'), 'offline': t('status.offline'), 'printing': t('dashboard.printing'),
            'paused': t('status.paused'), 'error': t('dashboard.error'), 'idle': t('status.idle'), 'finishing': t('status.finishing')
        };
        return map[status] || status;
    }

    getStatusColor(status) {
        const map = {
            'online': 'var(--green)', 'offline': 'var(--text-muted)',
            'printing': 'var(--accent-blue)', 'paused': 'var(--yellow)',
            'error': 'var(--red)', 'idle': 'var(--text-secondary)',
            'finishing': 'var(--purple)'
        };
        return map[status] || 'var(--text-muted)';
    }

    formatTime(seconds) {
        if (!seconds || seconds <= 0) return '';
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        if (h > 0) return `${h}h${m}m`;
        return `${m}m`;
    }

    formatDuration(seconds) {
        if (!seconds || seconds <= 0) return '-';
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        if (h > 0) return `${h}h ${m}m`;
        return `${m}m`;
    }

    formatDateTime(iso) {
        if (!iso) return '-';
        const d = new Date(iso);
        return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
    }

    escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    escapeJs(str) {
        return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    _getContrastTextColor(hexColor) {
        const c = (hexColor || '#CCCCCC').replace('#', '');
        const len = c.length >= 6 ? 6 : c.length;
        const r = parseInt(c.substring(0, 2), 16) || 0;
        const g = parseInt(c.substring(2, 4), 16) || 0;
        const b = parseInt(c.substring(4, 6), 16) || 0;
        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return luminance > 0.55 ? 'rgba(0,0,0,0.8)' : 'rgba(255,255,255,0.9)';
    }

    // ==================== API Calls ====================

    async addPrinter(data) {
        try {
            const res = await fetch('/api/printers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await res.json();
            if (result.status === 'ok') {
                this.showToast(t('toast.printer_added'), 'success');
                closeAddPrinterModal();
                this.loadPrinters();
            } else {
                this.showToast(result.message || t('toast.add_failed'), 'error');
            }
        } catch (e) {
            this.showToast('Network error, please retry', 'error');
        }
    }

    async removePrinter(id) {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.delete_printer')))) return;
        try {
            await fetch(`/api/printers/${id}`, { method: 'DELETE' });
            this.showToast(t('toast.printer_deleted'), 'info');
            this.loadPrinters();
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    async connectPrinter(id) {
        const card = document.querySelector(`.printer-card[data-printer-id="${id}"]`);
        const btn = card ? card.querySelector('.card-actions .btn-primary, .card-actions .btn-outline') : null;
        if (btn) { btn.classList.add('btn-loading'); btn.disabled = true; }
        try {
            await fetch(`/api/printers/${id}/connect`, { method: 'POST' });
            this.showToast(t('toast.connecting_printer', this._getPrinterName(id)), 'info');
        } catch (e) {
            this.showToast(t('toast.connection_failed'), 'error');
        } finally {
            if (btn) { btn.classList.remove('btn-loading'); btn.disabled = false; }
        }
    }

    async disconnectPrinter(id) {
        const card = document.querySelector(`.printer-card[data-printer-id="${id}"]`);
        const btn = card ? card.querySelector('.card-actions .btn-outline') : null;
        if (btn) { btn.classList.add('btn-loading'); btn.disabled = true; }
        try {
            await fetch(`/api/printers/${id}/disconnect`, { method: 'POST' });
            this.showToast(t('toast.disconnecting_printer', this._getPrinterName(id)), 'info');
        } catch (e) {
            this.showToast(t('toast.disconnect_failed'), 'error');
        } finally {
            if (btn) { btn.classList.remove('btn-loading'); btn.disabled = false; }
        }
    }

    _getPrinterName(id) {
        const p = this.printers.find(pr => pr.id === id);
        return p ? p.name : id;
    }

    async connectAll() {
        try {
            await fetch('/api/connect_all', { method: 'POST' });
            this.showToast(t('toast.connecting_all'), 'info');
        } catch (e) {
            this.showToast(t('toast.connection_failed'), 'error');
        }
    }

    async sendCommand(id, command, params = {}) {
        // Require confirmation for destructive 'stop' command
        if (command === 'stop') {
            const confirmed = await this.showConfirm(t('confirm.title_stop'), t('confirm.stop_print'));
            if (!confirmed) return;
        }
        try {
            await fetch(`/api/printers/${id}/command`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ command, params })
            });
            const cmdLabels = {
                'pause': t('dashboard.pause'), 'resume': t('dashboard.resume'), 'stop': t('dashboard.stop')
            };
            this.showToast(t('toast.command_sent', cmdLabels[command] || command), 'success');
        } catch (e) {
            this.showToast(t('toast.command_failed', command), 'error');
        }
    }

    showConfirm(title, message) {
        return new Promise((resolve) => {
            // Remove existing confirm dialog if any
            const existing = document.getElementById('confirmDialogOverlay');
            if (existing) existing.remove();

            const overlay = document.createElement('div');
            overlay.id = 'confirmDialogOverlay';
            overlay.className = 'confirm-overlay active';
            overlay.innerHTML = `
                <div class="confirm-dialog">
                    <div class="confirm-dialog-title">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
                        <span>${this.escapeHtml(title)}</span>
                    </div>
                    <div class="confirm-dialog-msg">${this.escapeHtml(message)}</div>
                    <div class="confirm-dialog-actions">
                        <button class="btn btn-sm btn-outline" id="confirmDialogCancel">${t('confirm.btn_cancel')}</button>
                        <button class="btn btn-sm btn-danger" id="confirmDialogOk">${t('confirm.btn_confirm')}</button>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);

            const cleanup = () => {
                overlay.classList.remove('active');
                setTimeout(() => overlay.remove(), 200);
            };

            overlay.querySelector('#confirmDialogOk').addEventListener('click', () => { cleanup(); resolve(true); });
            overlay.querySelector('#confirmDialogCancel').addEventListener('click', () => { cleanup(); resolve(false); });
            overlay.addEventListener('click', (e) => { if (e.target === overlay) { cleanup(); resolve(false); } });

            // Focus the cancel button by default (safer)
            overlay.querySelector('#confirmDialogCancel').focus();
        });
    }

    showToast(message, type = 'info') {
        const container = document.getElementById('toastContainer');
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        const icons = {
            success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><polyline points="20 6 9 17 4 12"/></svg>',
            error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
            info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
        };
        toast.innerHTML = `<span class="toast-icon">${icons[type] || icons.info}</span><span>${this.escapeHtml(message)}</span>`;
        container.appendChild(toast);
        setTimeout(() => {
            toast.classList.add('removing');
            setTimeout(() => toast.remove(), 300);
        }, this._settings.toastDuration * 1000 || 3000);
    }

    // ==================== Settings ====================

    async loadTheme() {
        try {
            const res = await fetch('/api/theme');
            const data = await res.json();
            this._theme = data.theme || 'auto';
        } catch (e) {
            this._theme = 'auto';
        }
        this.applyTheme(this._theme);
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
            if (this._theme === 'auto') this.applyTheme('auto');
        });
    }

    applyTheme(theme) {
        if (theme === 'auto') {
            const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
        } else {
            document.documentElement.setAttribute('data-theme', theme);
        }
        const sel = document.getElementById('settingTheme');
        if (sel) sel.value = theme;
        this._theme = theme;
    }

    _formatTemp(celsius) {
        if (celsius == null || isNaN(celsius)) return '--';
        const unit = this._settings?.tempUnit || 'celsius';
        if (unit === 'fahrenheit') {
            return (celsius * 9 / 5 + 32).toFixed(1) + '°F';
        }
        return celsius.toFixed(1) + '°C';
    }

    _formatTempInt(celsius) {
        if (celsius == null || isNaN(celsius)) return '--';
        const unit = this._settings?.tempUnit || 'celsius';
        if (unit === 'fahrenheit') {
            return Math.round(celsius * 9 / 5 + 32) + '°F';
        }
        return Math.round(celsius) + '°C';
    }

    _formatFileSize(bytes) {
        if (bytes == null || isNaN(bytes)) return '--';
        if (bytes < 1024) return bytes + ' B';
        const kb = bytes / 1024;
        if (kb < 1024) return kb.toFixed(1) + ' KB';
        const mb = kb / 1024;
        if (mb < 1024) return mb.toFixed(1) + ' MB';
        return (mb / 1024).toFixed(2) + ' GB';
    }

    async setTheme(theme) {
        this.applyTheme(theme);
        try {
            await fetch('/api/theme', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ theme })
            });
        } catch (e) { /* ignore */ }
        this.showToast('Theme saved', 'success');
    }

    saveSetting(key, value) {
        this._settings = this._settings || {};
        this._settings[key] = value;
        try {
            localStorage.setItem('xploreprint_settings', JSON.stringify(this._settings));
        } catch (e) { /* ignore */ }
        this.showToast(t('settings.saved'), 'success');
        if (key === 'inspectInterval') this._restartAutoInspect();
        if (key === 'tempUnit') this.renderDashboard();
    }

    async viewLogs() {
        const viewer = document.getElementById('logViewer');
        const content = document.getElementById('logViewerContent');
        const stats = document.getElementById('logViewerStats');
        viewer.style.display = 'block';
        content.textContent = t('misc.loading');
        try {
            const res = await fetch('/api/logs/view?lines=200');
            const data = await res.json();
            if (data.success) {
                stats.textContent = `Total ${data.total_lines} lines · ${data.file_size_kb} KB · Showing latest ${data.lines.length} lines`;
                content.textContent = data.lines.join('\n');
            } else {
                content.textContent = 'Load failed: ' + (data.message || 'Unknown error');
            }
        } catch (e) {
            content.textContent = 'Load failed: Network error';
        }
    }

    downloadLogs() {
        const a = document.createElement('a');
        a.href = '/api/logs/download';
        a.download = 'xploreprint.log';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        this.showToast('Downloading log file...', 'success');
    }

    async clearLogs() {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.clear_logs')))) return;
        try {
            const res = await fetch('/api/logs/clear', { method: 'POST' });
            const data = await res.json();
            if (data.success) {
                this.showToast(t('toast.logs_cleared'), 'success');
                const viewer = document.getElementById('logViewer');
                if (viewer && viewer.style.display !== 'none') {
                    const content = document.getElementById('logViewerContent');
                    const stats = document.getElementById('logViewerStats');
                    content.textContent = '(Logs cleared)';
                    stats.textContent = 'Total 0 lines · 0 KB';
                }
            } else {
                this.showToast(data.message || 'Clear failed', 'error');
            }
        } catch (e) {
            this.showToast('Clear failed: Network error', 'error');
        }
    }

    updateFilamentMinTempSetting() {
        const slider = document.getElementById('settingFilamentMinTemp');
        const input = document.getElementById('settingFilamentMinTempInput');
        const label = document.getElementById('settingFilamentMinTempLabel');
        if (slider && input) {
            if (document.activeElement === slider) {
                input.value = slider.value;
            } else if (document.activeElement === input) {
                slider.value = input.value;
            }
            const val = parseInt(input.value) || 190;
            if (label) label.textContent = val;
            this.saveSetting('filamentMinTemp', val);
        }
    }

    loadSettings() {
        try {
            this._settings = JSON.parse(localStorage.getItem('xploreprint_settings')) || {};
        } catch (e) {
            this._settings = {};
        }
        this._settings.toastDuration = parseInt(this._settings.toastDuration) || 3;
        this._settings.refreshInterval = parseInt(this._settings.refreshInterval) || 5;
        this._settings.inspectInterval = parseInt(this._settings.inspectInterval) || 60;
        this._settings.tempUnit = this._settings.tempUnit || 'celsius';
        this._settings.filamentMinTemp = parseInt(this._settings.filamentMinTemp) || 190;

        const refreshEl = document.getElementById('settingRefreshInterval');
        if (refreshEl) refreshEl.value = this._settings.refreshInterval;
        const inspectEl = document.getElementById('settingInspectInterval');
        if (inspectEl) inspectEl.value = this._settings.inspectInterval;
        const tempEl = document.getElementById('settingTempUnit');
        if (tempEl) tempEl.value = this._settings.tempUnit;
        const toastEl = document.getElementById('settingToastDuration');
        if (toastEl) toastEl.value = this._settings.toastDuration;
        const filamentMinTempEl = document.getElementById('settingFilamentMinTemp');
        if (filamentMinTempEl) filamentMinTempEl.value = this._settings.filamentMinTemp;
        const filamentMinTempInputEl = document.getElementById('settingFilamentMinTempInput');
        if (filamentMinTempInputEl) filamentMinTempInputEl.value = this._settings.filamentMinTemp;
        const filamentMinTempLabelEl = document.getElementById('settingFilamentMinTempLabel');
        if (filamentMinTempLabelEl) filamentMinTempLabelEl.textContent = this._settings.filamentMinTemp;

        this._restartAutoInspect();
    }

    // ==================== Diagnostics Tests ====================

    async runServerPing() {
        const resultEl = document.getElementById('serverPingResult');
        const btn = document.getElementById('serverPingBtn');
        const valueEl = resultEl.querySelector('.diag-value');
        btn.disabled = true;
        btn.textContent = 'Testing...';
        valueEl.textContent = '...';
        valueEl.className = 'diag-value';

        const t0 = performance.now();
        try {
            const resp = await fetch('/api/diagnostics/ping');
            const t1 = performance.now();
            const data = await resp.json();
            const rtt = Math.round(t1 - t0);
            valueEl.textContent = rtt;
            valueEl.className = rtt < 50 ? 'diag-value good' : rtt < 200 ? 'diag-value warn' : 'diag-value bad';
            this.showToast(`Server latency: ${rtt}ms`, 'info');
        } catch (e) {
            valueEl.textContent = t('toast.failed');
            valueEl.className = 'diag-value bad';
            this.showToast('Server connection failed', 'error');
        }
        btn.disabled = false;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>Start Test`;
    }

    async runPrinterPing() {
        const printerId = document.getElementById('diagPrinterSelect').value;
        if (!printerId) {
            this.showToast('Please select a printer first', 'error');
            return;
        }
        const resultEl = document.getElementById('printerPingResult');
        const btn = document.getElementById('printerPingBtn');
        const valueEl = resultEl.querySelector('.diag-value');
        btn.disabled = true;
        btn.textContent = 'Testing...';
        valueEl.textContent = '...';
        valueEl.className = 'diag-value';

        try {
            const resp = await fetch('/api/diagnostics/printer-latency', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ printer_id: printerId }),
            });
            const data = await resp.json();
            if (data.success) {
                const ms = data.printer_response_ms || data.latency_ms;
                valueEl.textContent = ms;
                valueEl.className = ms < 100 ? 'diag-value good' : ms < 500 ? 'diag-value warn' : 'diag-value bad';
                this.showToast(`Printer latency: ${ms}ms`, 'success');
            } else {
                valueEl.textContent = t('toast.failed');
                valueEl.className = 'diag-value bad';
                this.showToast(data.message || 'Test failed', 'error');
            }
        } catch (e) {
            valueEl.textContent = t('toast.failed');
            valueEl.className = 'diag-value bad';
            this.showToast('Request failed', 'error');
        }
        btn.disabled = false;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>Start Test`;
    }

    updateDiagPrinterList() {
        const select = document.getElementById('diagPrinterSelect');
        if (!select) return;
        const currentVal = select.value;
        select.innerHTML = '<option value="">Select printer...</option>';
        this.printers.forEach(p => {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.name;
            if (p.id === currentVal) opt.selected = true;
            select.appendChild(opt);
        });
    }

    async refreshAMSData() {
        const onlinePrinters = this.printers.filter(p => p.status !== 'offline');
        for (const printer of onlinePrinters) {
            try {
                const resp = await fetch(`/api/printers/${printer.id}/ams`);
                const amsData = await resp.json();
                if (amsData && amsData.length > 0) {
                    const amsUnits = [];
                    amsData.forEach(ams => {
                        ams.trays.forEach(tray => {
                            const color = tray.color || '#CCCCCC';
                            const material = tray.material || 'Unknown';
                            const materialClean = material.includes('_') ? material.split('_').pop() : material;
                            amsUnits.push({
                                tray_id: parseInt(`${ams.ams_id}${tray.tray_id}`),
                                color: color,
                                material: materialClean,
                                temperature: ams.temperature || 0,
                                remaining: 100,
                            });
                        });
                    });
                    if (amsUnits.length > 0) {
                        const existing = this.printers.find(p => p.id === printer.id);
                        if (existing) {
                            existing.ams_units = amsUnits;
                        }
                    }
                }
            } catch (e) {
                /* silent fail - AMS data may not be available */
            }
        }
    }

    editAmsColor(printerId, trayIndex) {
        const printer = this.printers.find(p => p.id === printerId);
        if (!printer || !printer.ams_units || !printer.ams_units[trayIndex]) return;

        const tray = printer.ams_units[trayIndex];
        const currentColor = (tray.color || '#CCCCCC').substring(0, 7);

        // Create a temporary color picker modal
        const existing = document.getElementById('amsColorPickerModal');
        if (existing) existing.remove();

        const modal = document.createElement('div');
        modal.id = 'amsColorPickerModal';
        modal.className = 'modal-overlay active';
        modal.innerHTML = `
            <div class="modal" style="width:360px;">
                <div class="modal-header">
                    <h3>${t('ams.edit_color_title')}</h3>
                    <button class="modal-close" onclick="document.getElementById('amsColorPickerModal').remove()">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                </div>
                <div class="ams-color-modal-body">
                    <div class="ams-color-info">
                        <label>${t('ams.tray_info')}</label>
                        <div class="tray-detail">${tray.material} — Tray ${tray.tray_id}</div>
                    </div>
                    <div class="ams-color-info">
                        <label>${t('ams.color_value')}</label>
                        <div class="ams-color-input-row">
                            <input type="color" id="amsColorPickerInput" value="${currentColor}">
                            <input type="text" id="amsColorTextInput" value="${currentColor}" maxlength="7">
                            <div class="ams-color-preview" id="amsColorPreview" style="background:${currentColor};"></div>
                        </div>
                    </div>
                    <div class="ams-color-presets">
                        <label>${t('ams.preset_colors')}</label>
                        <div class="ams-color-swatch-grid">
                            ${['#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF', '#FF8800', '#8800FF', '#0088FF', '#CCCCCC'].map(c =>
                                `<div class="ams-color-swatch" style="background:${c};" data-color="${c}" title="${c}"></div>`
                            ).join('')}
                        </div>
                    </div>
                    <div class="ams-color-actions">
                        <button class="btn btn-outline" onclick="document.getElementById('amsColorPickerModal').remove()">${t('modal.cancel')}</button>
                        <button class="btn btn-primary" id="amsColorConfirmBtn">${t('ams.apply_color')}</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        // Sync color picker and text input
        const pickerInput = modal.querySelector('#amsColorPickerInput');
        const textInput = modal.querySelector('#amsColorTextInput');
        const preview = modal.querySelector('#amsColorPreview');
        pickerInput.addEventListener('input', () => {
            textInput.value = pickerInput.value;
            preview.style.background = pickerInput.value;
        });
        textInput.addEventListener('input', () => {
            if (/^#[0-9A-Fa-f]{6}$/.test(textInput.value)) {
                pickerInput.value = textInput.value;
                preview.style.background = textInput.value;
            }
        });

        // Preset swatches
        modal.querySelectorAll('.ams-color-swatch').forEach(swatch => {
            swatch.addEventListener('click', () => {
                const c = swatch.dataset.color;
                pickerInput.value = c;
                textInput.value = c;
                preview.style.background = c;
            });
        });

        // Confirm button
        modal.querySelector('#amsColorConfirmBtn').addEventListener('click', async () => {
            const newColor = textInput.value;
            if (!/^#[0-9A-Fa-f]{6}$/.test(newColor)) {
                this.showToast(t('ams.invalid_color'), 'error');
                return;
            }
            try {
                // Determine ams_id and tray_id from the tray_id combined value
                const combinedId = tray.tray_id;
                const combinedStr = String(combinedId);
                const amsId = parseInt(combinedStr.substring(0, combinedStr.length - 1)) || 0;
                const trayId = parseInt(combinedStr.substring(combinedStr.length - 1)) || 0;

                const resp = await fetch(`/api/printers/${printerId}/ams/color`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ams_id: amsId, tray_id: trayId, color: newColor })
                });
                const result = await resp.json();
                if (result.success) {
                    // Update local data
                    tray.color = newColor.toUpperCase() + 'FF';
                    this.showToast(t('ams.color_updated'), 'success');
                    modal.remove();
                    this.renderPrinterList();
                } else {
                    this.showToast(result.message || t('ams.color_failed'), 'error');
                }
            } catch (e) {
                this.showToast(t('ams.color_failed'), 'error');
            }
        });

        // Close on backdrop click
        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.remove();
        });
    }

    // ==================== Print Operations ====================

    renderOperations() {
        const container = document.getElementById('operationsContainer');
        const onlinePrinters = this.printers.filter(p => p.status !== 'offline');

        if (onlinePrinters.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <p>${t('ops.no_printers')}</p>
                    <span>${t('ops.no_printers_hint')}</span>
                </div>
            `;
            return;
        }

        const currentPrinterId = container.dataset.selectedPrinter ||
            (this._selectedOpsPrinter || onlinePrinters[0].id);
        const printer = onlinePrinters.find(p => p.id === currentPrinterId) || onlinePrinters[0];
        this._selectedOpsPrinter = printer.id;

        const isPrinting = printer.status === 'printing' || printer.status === 'paused';
        const isPaused = printer.status === 'paused';

        container.innerHTML = `
            <div class="operations-printer-select">
                <select class="form-input" id="opsPrinterSelect">
                    ${onlinePrinters.map(p => `
                        <option value="${p.id}" ${p.id === printer.id ? 'selected' : ''}>
                            ${this.escapeHtml(p.name)} (${p.model}) - ${this.getStatusText(p.status)}
                        </option>
                    `).join('')}
                </select>
                <button class="btn btn-sm btn-outline" onclick="manager.refreshOperations()">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 11-2.12-9.36L23 10"/></svg>
                    ${t('ops.refresh')}
                </button>
            </div>

            <div class="ops-grid">
                <div class="ops-card">
                    <div class="ops-card-header">
                        <div class="ops-card-icon temp">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><path d="M14 14.76V3.5a2.5 2.5 0 00-5 0v11.26a4.5 4.5 0 105 0z"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.temp_control')}</h4>
                            <div class="ops-card-subtitle">${t('ops.temp_current', this._formatTempInt(printer.nozzle_temp), this._formatTempInt(printer.bed_temp))}</div>
                        </div>
                    </div>
                    <div class="temp-control-row">
                        <span class="temp-control-label">${t('dashboard.nozzle')}</span>
                        <div class="temp-control-input">
                            <input type="range" id="nozzleTempSlider" min="0" max="300" oninput="document.getElementById('nozzleTempInput').value=this.value">
                            <input type="number" id="nozzleTempInput" min="0" max="300" value="${printer.nozzle_temp || 0}" oninput="document.getElementById('nozzleTempSlider').value=this.value">
                        </div>
                        <span class="temp-control-value">${this._settings?.tempUnit === 'fahrenheit' ? '°F' : '°C'}</span>
                    </div>
                    <div class="temp-control-row">
                        <span class="temp-control-label">${t('dashboard.bed')}</span>
                        <div class="temp-control-input">
                            <input type="range" id="bedTempSlider" min="0" max="120" oninput="document.getElementById('bedTempInput').value=this.value">
                            <input type="number" id="bedTempInput" min="0" max="120" value="${printer.bed_temp || 0}" oninput="document.getElementById('bedTempSlider').value=this.value">
                        </div>
                        <span class="temp-control-value">${this._settings?.tempUnit === 'fahrenheit' ? '°F' : '°C'}</span>
                    </div>
                    <button class="btn btn-primary btn-sm temp-apply" onclick="manager.applyTemperatures()">${t('ops.apply_temp')}</button>
                </div>

                <div class="ops-card">
                    <div class="ops-card-header">
                        <div class="ops-card-icon fan">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><circle cx="12" cy="12" r="10"/><path d="M12 12v-4a4 4 0 014 4z"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.part_fan')}</h4>
                            <div class="ops-card-subtitle">${t('ops.part_fan_subtitle')}</div>
                        </div>
                    </div>
                    <div class="fan-control">
                        <span class="fan-speed-display" id="fanSpeedDisplay">128</span>
                        <input type="range" id="fanSpeedSlider" min="0" max="255" value="128" oninput="document.getElementById('fanSpeedDisplay').textContent = this.value">
                    </div>
                    <div class="fan-presets">
                        <span class="fan-preset" onclick="manager.setFanSpeedUI(0)">${t('ops.off')}</span>
                        <span class="fan-preset" onclick="manager.setFanSpeedUI(64)">25%</span>
                        <span class="fan-preset" onclick="manager.setFanSpeedUI(128)">50%</span>
                        <span class="fan-preset" onclick="manager.setFanSpeedUI(192)">75%</span>
                        <span class="fan-preset" onclick="manager.setFanSpeedUI(255)">100%</span>
                    </div>
                    <button class="btn btn-primary btn-sm temp-apply" onclick="manager.applyPartFan()">${t('ops.apply')}</button>
                </div>

                <div class="ops-card">
                    <div class="ops-card-header">
                        <div class="ops-card-icon" style="background:rgba(16,185,129,0.12);color:var(--green);">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><circle cx="12" cy="12" r="10"/><path d="M12 12v-4a4 4 0 014 4z"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.aux_fan')}</h4>
                            <div class="ops-card-subtitle">${t('ops.aux_fan_subtitle')}</div>
                        </div>
                    </div>
                    <div class="fan-control">
                        <span class="fan-speed-display" id="auxFanSpeedDisplay" style="color:var(--green);">128</span>
                        <input type="range" id="auxFanSpeedSlider" min="0" max="255" value="128" oninput="document.getElementById('auxFanSpeedDisplay').textContent = this.value">
                    </div>
                    <div class="fan-presets">
                        <span class="fan-preset" onclick="manager.setAuxFanSpeedUI(0)">${t('ops.off')}</span>
                        <span class="fan-preset" onclick="manager.setAuxFanSpeedUI(64)">25%</span>
                        <span class="fan-preset" onclick="manager.setAuxFanSpeedUI(128)">50%</span>
                        <span class="fan-preset" onclick="manager.setAuxFanSpeedUI(192)">75%</span>
                        <span class="fan-preset" onclick="manager.setAuxFanSpeedUI(255)">100%</span>
                    </div>
                    <button class="btn btn-primary btn-sm temp-apply" onclick="manager.applyAuxFan()">${t('ops.apply')}</button>
                </div>

                <div class="ops-card full-width">
                    <div class="ops-card-header">
                        <div class="ops-card-icon" style="background:rgba(245,158,11,0.12);color:var(--yellow);">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><circle cx="12" cy="12" r="10"/><path d="M12 12v-4a4 4 0 014 4z"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.chamber_fan')}</h4>
                            <div class="ops-card-subtitle">${t('ops.chamber_fan_subtitle')}</div>
                        </div>
                    </div>
                    <div class="fan-control">
                        <span class="fan-speed-display" id="chamberFanSpeedDisplay" style="color:var(--yellow);">128</span>
                        <input type="range" id="chamberFanSpeedSlider" min="0" max="255" value="128" oninput="document.getElementById('chamberFanSpeedDisplay').textContent = this.value">
                    </div>
                    <div class="fan-presets">
                        <span class="fan-preset" onclick="manager.setChamberFanSpeedUI(0)">${t('ops.off')}</span>
                        <span class="fan-preset" onclick="manager.setChamberFanSpeedUI(64)">25%</span>
                        <span class="fan-preset" onclick="manager.setChamberFanSpeedUI(128)">50%</span>
                        <span class="fan-preset" onclick="manager.setChamberFanSpeedUI(192)">75%</span>
                        <span class="fan-preset" onclick="manager.setChamberFanSpeedUI(255)">100%</span>
                    </div>
                    <button class="btn btn-primary btn-sm temp-apply" onclick="manager.applyChamberFan()">${t('ops.apply')}</button>
                </div>

                <div class="ops-card">
                    <div class="ops-card-header">
                        <div class="ops-card-icon speed">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.print_speed')}</h4>
                            <div class="ops-card-subtitle">${isPrinting ? t('ops.speed_printing') : t('ops.speed_idle')}</div>
                        </div>
                    </div>
                    <div class="speed-control">
                        <button class="speed-btn" onclick="manager.setSpeed('${printer.id}', 1)">
                            🐢 ${t('ops.slow')}
                            <span class="speed-label">50%</span>
                        </button>
                        <button class="speed-btn" onclick="manager.setSpeed('${printer.id}', 2)">
                            🐇 ${t('ops.standard')}
                            <span class="speed-label">100%</span>
                        </button>
                        <button class="speed-btn" onclick="manager.setSpeed('${printer.id}', 3)">
                            🦊 ${t('ops.fast')}
                            <span class="speed-label">124%</span>
                        </button>
                        <button class="speed-btn" onclick="manager.setSpeed('${printer.id}', 4)">
                            🚀 ${t('ops.turbo')}
                            <span class="speed-label">166%</span>
                        </button>
                    </div>
                </div>

                <div class="ops-card">
                    <div class="ops-card-header">
                        <div class="ops-card-icon light">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.led_light')}</h4>
                            <div class="ops-card-subtitle">${t('ops.led_subtitle')}</div>
                        </div>
                    </div>
                    <div class="light-toggle">
                        <span class="light-status on" id="lightStatus">${t('ops.on')}</span>
                        <div class="toggle-switch on" id="lightToggle" onclick="manager.toggleLight('${printer.id}')"></div>
                    </div>
                </div>

                <div class="ops-card full-width">
                    <div class="ops-card-header">
                        <div class="ops-card-icon move">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.xyz_movement')}</h4>
                            <div class="ops-card-subtitle">${isPrinting ? t('ops.xyz_pause_hint') : t('ops.xyz_joystick') + ' <span id="stepDisplay">±1</span>'}</div>
                        </div>
                    </div>
                    <div class="joystick-container">
                        <div class="joystick-step-selector">
                            <button class="step-btn active" data-step="1" onclick="manager.setMoveStep(1, this)">±1 mm</button>
                            <button class="step-btn" data-step="10" onclick="manager.setMoveStep(10, this)">±10 mm</button>
                        </div>
                        <div class="joystick-pad">
                            <button class="joy-btn joy-up" onclick="manager.moveAxis('${printer.id}', 'Y', manager._moveStep || 1)" title="Y+">▲<span>Y+</span></button>
                            <button class="joy-btn joy-left" onclick="manager.moveAxis('${printer.id}', 'X', -(manager._moveStep || 1))" title="X-">◄<span>X-</span></button>
                            <button class="joy-btn joy-home" onclick="manager.sendCommand('${printer.id}','home')" title="Home">🏠</button>
                            <button class="joy-btn joy-right" onclick="manager.moveAxis('${printer.id}', 'X', (manager._moveStep || 1))" title="X+"><span>X+</span>►</button>
                            <button class="joy-btn joy-down" onclick="manager.moveAxis('${printer.id}', 'Y', -(manager._moveStep || 1))" title="Y-"><span>Y-</span>▼</button>
                        </div>
                        <div class="joystick-z-control">
                            <button class="joy-btn joy-z-up" onclick="manager.moveAxis('${printer.id}', 'Z', (manager._moveStep || 1))" title="Z+">⬆ Z+<span id="zStepUp">1</span></button>
                            <button class="joy-btn joy-z-down" onclick="manager.moveAxis('${printer.id}', 'Z', -(manager._moveStep || 1))" title="Z-">⬇ Z-<span id="zStepDown">1</span></button>
                        </div>
                    </div>
                </div>

                <div class="ops-card full-width">
                    <div class="ops-card-header">
                        <div class="ops-card-icon gcode">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.gcode_send')}</h4>
                            <div class="ops-card-subtitle">${t('ops.gcode_subtitle')}</div>
                        </div>
                    </div>
                    <div class="gcode-input-row">
                        <input type="text" id="gcodeInput" placeholder="${t('ops.gcode_placeholder')}" onkeydown="if(event.key==='Enter') manager.sendGcode('${printer.id}')">
                        <button class="btn btn-primary btn-sm" onclick="manager.sendGcode('${printer.id}')">${t('ops.send')}</button>
                    </div>
                    <div class="gcode-history" id="gcodeHistory"></div>
                </div>

                <div class="ops-card full-width">
                    <div class="ops-card-header">
                        <div class="ops-card-icon" style="background:rgba(239,68,68,0.12);color:var(--danger);">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><path d="M14 14.76V3.5a2.5 2.5 0 00-5 0v11.26a4.5 4.5 0 105 0z"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.extruder')}</h4>
                            <div class="ops-card-subtitle">${t('ops.extruder_subtitle', this._formatTempInt(printer.nozzle_temp), '<span id="extruderTargetDisplay">--</span>')}</div>
                        </div>
                    </div>
                    <div class="extruder-control-row">
                        <div class="extruder-temp-control">
                            <span class="temp-control-label">${t('ops.nozzle_temp')}</span>
                            <div class="temp-control-input">
                                <input type="range" id="extruderTempSlider" min="0" max="300" value="${printer.nozzle_temp || 0}" oninput="manager.updateExtruderTemp()">
                                <input type="number" id="extruderTempInput" min="0" max="300" value="${printer.nozzle_temp || 0}" oninput="manager.updateExtruderTemp()">
                            </div>
                            <span class="temp-control-value">${this._settings?.tempUnit === 'fahrenheit' ? '°F' : '°C'}</span>
                        </div>
                        <button class="btn btn-primary btn-sm" onclick="manager.applyExtruderTemp('${printer.id}')">${t('ops.heat')}</button>
                    </div>
${printer.ams_units && printer.ams_units.length > 0 ? `
                    <div class="extruder-ams-row">
                        <span class="ams-select-label">${t('ops.select_ams_slot')}</span>
                        <select class="form-input" id="filamentAmsSelect">
                            ${printer.ams_units.map(t => {
                                const amsId = Math.floor(t.tray_id / 10);
                                const trayId = t.tray_id % 10;
                                return `<option value="${amsId},${trayId}">AMS ${amsId+1} Slot ${trayId+1} — ${t.material} ${t.remaining}%</option>`;
                            }).join('')}
                        </select>
                    </div>
` : ''}
                    <div class="extruder-filament-row">
                        <button class="btn btn-outline btn-sm filament-btn" id="loadFilamentBtn" onclick="manager.loadFilamentFromAms('${printer.id}')" disabled title="${t('ops.load_title')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polyline points="22 2 13.5 10.5"/><polyline points="11 13 2 22"/></svg>
                            ${t('ops.load')}
                        </button>
                        <button class="btn btn-outline btn-sm filament-btn" id="unloadFilamentBtn" onclick="manager.sendCommand('${printer.id}','unload_filament')" disabled title="${t('ops.unload_title')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;transform:rotate(180deg);"><polyline points="22 2 13.5 10.5"/><polyline points="11 13 2 22"/></svg>
                            ${t('ops.unload')}
                        </button>
                        <span class="filament-lock-hint" id="filamentLockHint">🔒 ${t('ops.filament_lock', '<b>' + this._formatTempInt(190) + '</b>')}</span>
                    </div>
                </div>

                ${isPrinting ? `
                <div class="ops-card full-width">
                    <div class="ops-card-header">
                        <div class="ops-card-icon" style="background:rgba(245,158,11,0.12);color:var(--yellow);">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                        </div>
                        <div>
                            <h4>${t('ops.print_control')}</h4>
                            <div class="ops-card-subtitle">${printer.current_file || t('ops.unknown_file')} · ${printer.print_progress}%</div>
                        </div>
                    </div>
                    <div class="card-actions" style="margin-top:0;">
                        ${isPaused ? `
                            <button class="btn btn-success" onclick="manager.sendCommand('${printer.id}','resume')">▶ ${t('ops.resume_print')}</button>
                        ` : `
                            <button class="btn btn-outline" onclick="manager.sendCommand('${printer.id}','pause')">⏸ ${t('dashboard.pause')}</button>
                        `}
                        <button class="btn btn-danger" onclick="manager.sendCommand('${printer.id}','stop')">⏹ ${t('dashboard.stop')}</button>
                    </div>
                </div>
                ` : ''}
            </div>
        `;

        this.bindOperationsEvents(printer);
        this._updateFilamentButtons(printer.nozzle_temp || 0);
    }

    bindOperationsEvents(printer) {
        const select = document.getElementById('opsPrinterSelect');
        if (select) {
            select.addEventListener('change', (e) => {
                this._selectedOpsPrinter = e.target.value;
                this.renderOperations();
            });
        }
    }

    refreshOperations() {
        this.renderOperations();
    }

    applyTemperatures() {
        const printerId = this._selectedOpsPrinter;
        if (!printerId) return;
        const nozzleRaw = document.getElementById('nozzleTempInput').value;
        const bedRaw = document.getElementById('bedTempInput').value;
        const nozzleTemp = nozzleRaw !== '' ? parseInt(nozzleRaw) : NaN;
        const bedTemp = bedRaw !== '' ? parseInt(bedRaw) : NaN;
        if (!isNaN(nozzleTemp)) {
            this.sendCommand(printerId, 'set_nozzle_temp', { temp: nozzleTemp });
        }
        if (!isNaN(bedTemp)) {
            this.sendCommand(printerId, 'set_bed_temp', { temp: bedTemp });
        }
        this.showToast(`Temperature set: Nozzle ${this._formatTempInt(nozzleTemp)} / Bed ${this._formatTempInt(bedTemp)}`, 'info');
    }

    setFanSpeed(speed) {
        const printerId = this._selectedOpsPrinter;
        if (!printerId) return;
        this.sendCommand(printerId, 'set_fan', { speed: parseInt(speed) });
        this.showToast(`Part fan speed set to ${speed}`, 'info');
    }

    setFanSpeedUI(speed) {
        document.getElementById('fanSpeedSlider').value = speed;
        document.getElementById('fanSpeedDisplay').textContent = speed;
        this.setFanSpeed(speed);
    }

    setAuxFanSpeed(speed) {
        const printerId = this._selectedOpsPrinter;
        if (!printerId) return;
        this.sendCommand(printerId, 'set_aux_fan', { speed: parseInt(speed) });
        this.showToast(`Aux fan speed set to ${speed}`, 'info');
    }

    setAuxFanSpeedUI(speed) {
        document.getElementById('auxFanSpeedSlider').value = speed;
        document.getElementById('auxFanSpeedDisplay').textContent = speed;
        this.setAuxFanSpeed(speed);
    }

    setChamberFanSpeed(speed) {
        const printerId = this._selectedOpsPrinter;
        if (!printerId) return;
        this.sendCommand(printerId, 'set_chamber_fan', { speed: parseInt(speed) });
        this.showToast(`Chamber fan speed set to ${speed}`, 'info');
    }

    setChamberFanSpeedUI(speed) {
        document.getElementById('chamberFanSpeedSlider').value = speed;
        document.getElementById('chamberFanSpeedDisplay').textContent = speed;
        this.setChamberFanSpeed(speed);
    }

    applyPartFan() {
        const speed = parseInt(document.getElementById('fanSpeedSlider').value) || 0;
        this.setFanSpeed(speed);
    }

    applyAuxFan() {
        const speed = parseInt(document.getElementById('auxFanSpeedSlider').value) || 0;
        this.setAuxFanSpeed(speed);
    }

    applyChamberFan() {
        const speed = parseInt(document.getElementById('chamberFanSpeedSlider').value) || 0;
        this.setChamberFanSpeed(speed);
    }

    updateExtruderTemp() {
        const slider = document.getElementById('extruderTempSlider');
        const input = document.getElementById('extruderTempInput');
        const targetDisplay = document.getElementById('extruderTargetDisplay');
        if (slider && input) {
            if (document.activeElement === slider) {
                input.value = slider.value;
            } else if (document.activeElement === input) {
                slider.value = input.value;
            }
            const temp = parseInt(input.value) || 0;
            if (targetDisplay) targetDisplay.textContent = this._formatTempInt(temp);
        }
    }

    _updateFilamentButtons(actualTemp) {
        const MIN_TEMP = parseInt(this._settings?.filamentMinTemp) || 190;
        const loadBtn = document.getElementById('loadFilamentBtn');
        const unloadBtn = document.getElementById('unloadFilamentBtn');
        const lockHint = document.getElementById('filamentLockHint');
        const unlocked = actualTemp >= MIN_TEMP;
        if (loadBtn) {
            loadBtn.disabled = !unlocked;
            loadBtn.style.opacity = unlocked ? '1' : '0.5';
        }
        if (unloadBtn) {
            unloadBtn.disabled = !unlocked;
            unloadBtn.style.opacity = unlocked ? '1' : '0.5';
        }
        if (lockHint) {
            if (unlocked) {
                lockHint.innerHTML = '✅ ' + t('ops.filament_unlocked');
                lockHint.style.color = 'var(--accent-green)';
            } else {
                lockHint.innerHTML = '🔒 ' + t('ops.filament_lock_current', '<b>' + this._formatTempInt(MIN_TEMP) + '</b>', this._formatTemp(actualTemp));
                lockHint.style.color = 'var(--text-muted)';
            }
        }
    }

    loadFilamentFromAms(printerId) {
        const select = document.getElementById('filamentAmsSelect');
        let amsId = null, trayId = null;
        if (select && select.value) {
            const parts = select.value.split(',');
            amsId = parseInt(parts[0]);
            trayId = parseInt(parts[1]);
        }
        this.sendCommand(printerId, 'load_filament', { ams_id: amsId, tray_id: trayId });
        this.showToast('Loading filament...', 'info');
    }

    setMoveStep(step, btn) {
        this._moveStep = step;
        document.getElementById('stepDisplay').textContent = '±' + step;
        const zUp = document.getElementById('zStepUp');
        const zDown = document.getElementById('zStepDown');
        if (zUp) zUp.textContent = step;
        if (zDown) zDown.textContent = step;
        document.querySelectorAll('.step-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
    }

    moveAxis(printerId, axis, distance) {
        if (axis === 'X') {
            this.sendCommand(printerId, 'move_x', { distance: Math.abs(distance) });
        } else if (axis === 'Y') {
            this.sendCommand(printerId, 'move_y', { distance: Math.abs(distance) });
        } else if (axis === 'Z') {
            this.sendCommand(printerId, 'move_z', { distance: parseFloat(distance) });
        }
        const dir = distance > 0 ? '+' : '';
        this.showToast(`${axis} axis moved ${dir}${distance}mm`, 'info');
    }

    setSpeed(printerId, level) {
        const labels = { 1: 'Slow (50%)', 2: 'Standard (100%)', 3: 'Fast (124%)', 4: 'Turbo (166%)' };
        this.sendCommand(printerId, 'set_speed', { level });
        this.showToast(`Print speed set to ${labels[level]}`, 'info');
    }

    toggleLight(printerId) {
        const toggle = document.getElementById('lightToggle');
        const status = document.getElementById('lightStatus');
        if (toggle && status) {
            const isOn = toggle.classList.contains('on');
            if (isOn) {
                this.sendCommand(printerId, 'led_off');
                toggle.classList.remove('on');
                status.classList.remove('on');
                status.textContent = 'Off';
            } else {
                this.sendCommand(printerId, 'led_on');
                toggle.classList.add('on');
                status.classList.add('on');
                status.textContent = 'On';
            }
        }
    }

    sendGcode(printerId) {
        const input = document.getElementById('gcodeInput');
        if (!input) return;
        const gcode = input.value.trim();
        if (!gcode) return;
        this.sendCommand(printerId, 'send_gcode', { gcode });
        this.showToast(`G-code sent: ${gcode}`, 'info');
        const history = document.getElementById('gcodeHistory');
        if (history) {
            history.innerHTML = `<span style="color:var(--green);">▶ ${this.escapeHtml(gcode)}</span><br>` + history.innerHTML;
        }
        input.value = '';
    }

    toggleVideo(printerId) {
        const panel = document.getElementById(`video-${printerId}`);
        if (!panel) return;
        if (panel.style.display === 'none') {
            panel.style.display = 'block';
            this._startVideoPoll(printerId);
        } else {
            panel.style.display = 'none';
            this._stopVideoPoll(printerId);
        }
    }

    _startVideoPoll(printerId) {
        if (!this._videoTimers) this._videoTimers = {};
        if (!this._videoBlobs) this._videoBlobs = {};
        this._stopVideoPoll(printerId);
        const poll = () => {
            const img = document.getElementById(`video-img-${printerId}`);
            const placeholder = document.getElementById(`video-placeholder-${printerId}`);
            if (!img) {
                this._stopVideoPoll(printerId);
                return;
            }
            const panel = document.getElementById(`video-${printerId}`);
            if (panel && panel.style.display === 'none') {
                this._stopVideoPoll(printerId);
                return;
            }
            const url = `/api/printers/${printerId}/snapshot?t=${Date.now()}`;
            fetch(url)
                .then(res => {
                    if (!res.ok) throw new Error('no frame');
                    return res.blob();
                })
                .then(blob => {
                    const objectUrl = URL.createObjectURL(blob);
                    const oldUrl = this._videoBlobs[printerId];
                    img.src = objectUrl;
                    this._videoBlobs[printerId] = objectUrl;
                    img.style.opacity = '1';
                    if (placeholder) placeholder.style.display = 'none';
                    if (oldUrl) URL.revokeObjectURL(oldUrl);
                })
                .catch(() => {
                    if (!img.src || img.style.opacity === '0') {
                        if (placeholder) {
                            placeholder.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg><span>Waiting for video stream...</span>`;
                            placeholder.style.display = 'flex';
                        }
                    }
                });
        };
        poll();
        this._videoTimers[printerId] = setInterval(poll, 500);
    }

    _stopVideoPoll(printerId) {
        if (this._videoTimers && this._videoTimers[printerId]) {
            clearInterval(this._videoTimers[printerId]);
            delete this._videoTimers[printerId];
        }
        if (this._videoBlobs && this._videoBlobs[printerId]) {
            URL.revokeObjectURL(this._videoBlobs[printerId]);
            delete this._videoBlobs[printerId];
        }
    }

    async inspectPrint(printerId) {
        const statusEl = document.getElementById(`inspect-status-${printerId}`);
        const resultEl = document.getElementById(`inspect-result-${printerId}`);
        if (statusEl) { statusEl.textContent = '⏳ Downloading snapshot...'; statusEl.className = 'inspect-status'; }
        if (resultEl) resultEl.style.display = 'none';
        try {
            const snapRes = await fetch(`/api/printers/${printerId}/snapshot`);
            if (!snapRes.ok) {
                if (statusEl) statusEl.textContent = '❌ Cannot access camera feed';
                return;
            }
            const blob = await snapRes.blob();
            if (statusEl) statusEl.textContent = '⏳ Inspecting...';
            const formData = new FormData();
            formData.append('image', blob, 'snapshot.jpg');
            const res = await fetch('/api/inspect/predict', { method: 'POST', body: formData });
            const data = await res.json();
            if (!data.success) {
                if (statusEl) statusEl.textContent = '❌ ' + (data.message || 'Inspection failed');
                return;
            }
            if (statusEl) statusEl.textContent = data.is_anomaly ? '⚠️ Anomaly detected' : '✅ Normal';
            if (statusEl) statusEl.className = 'inspect-status ' + (data.is_anomaly ? 'inspect-anomaly' : 'inspect-normal');
            if (resultEl) {
                resultEl.style.display = 'block';
                resultEl.innerHTML = this._buildInspectResultHTML(data);
            }
            const printer = this.printers.find(p => p.id === printerId);
            this._showInspectPopup(printer ? printer.name : printerId, data);
        } catch (e) {
            if (statusEl) statusEl.textContent = '❌ Network error';
        }
    }

    async checkCVHealth() {
        try {
            const res = await fetch('/api/inspect/health');
            const data = await res.json();
            this._cvHealthy = data.success && data.message === 'pong';
            this._cvTimestamp = data.timestamp || null;
        } catch (e) {
            this._cvHealthy = false;
        }
        this._updateCVHealthDots();
    }

    _startAutoInspect() {
        this._stopAutoInspect();
        const interval = parseInt(this._settings?.inspectInterval) || 0;
        if (interval <= 0) return;
        this._autoInspectTimer = setInterval(() => this._autoInspectTick(), interval * 1000);
    }

    _stopAutoInspect() {
        if (this._autoInspectTimer) {
            clearInterval(this._autoInspectTimer);
            this._autoInspectTimer = null;
        }
    }

    _restartAutoInspect() {
        this._stopAutoInspect();
        this._startAutoInspect();
    }

    async _autoInspectTick() {
        const printing = this.printers.filter(p => p.status === 'printing');
        if (printing.length === 0) return;
        for (const printer of printing) {
            try {
                const snapRes = await fetch(`/api/printers/${printer.id}/snapshot`);
                if (!snapRes.ok) continue;
                const blob = await snapRes.blob();
                const formData = new FormData();
                formData.append('image', blob, 'snapshot.jpg');
                const res = await fetch('/api/inspect/predict', { method: 'POST', body: formData });
                const data = await res.json();
                if (data.success && data.is_anomaly && this._toastTimer === null) {
                    this.showToast(`⚠️ ${printer.name}: Print anomaly detected (${data.confidence.toFixed(1)}%)`, 'error');
                }
                const statusEl = document.getElementById(`inspect-status-${printer.id}`);
                if (statusEl && data.success) {
                    statusEl.textContent = data.is_anomaly ? '⚠️ Anomaly detected' : '✅ Normal';
                    statusEl.className = 'inspect-status ' + (data.is_anomaly ? 'inspect-anomaly' : 'inspect-normal');
                }
            } catch (e) { /* ignore auto-inspect errors */ }
        }
    }

    _showInspectPopup(printerName, data) {
        const popup = document.getElementById('inspectPopup');
        const body = document.getElementById('inspectPopupBody');
        if (!popup || !body) return;
        popup.style.display = 'block';
        const anomalyClass = data.is_anomaly ? 'inspect-card-anomaly' : 'inspect-card-normal';
        const anomalyText = data.is_anomaly ? '⚠️ Anomaly' : '✅ Normal';
        body.innerHTML = `
            <div style="margin-bottom:6px;font-weight:600;font-size:13px;">${printerName || 'Printer'}</div>
            <div class="inspect-grid ${anomalyClass}" style="margin-bottom:8px;">
                <div class="inspect-header">
                    <span class="inspect-label-text">${data.label || 'N/A'}</span>
                    <span class="inspect-anomaly-badge">${anomalyText}</span>
                </div>
                <div class="inspect-row"><span class="inspect-key">Confidence</span><span class="inspect-val">${data.confidence != null ? data.confidence.toFixed(1) + '%' : 'N/A'}</span></div>
                <div class="inspect-row"><span class="inspect-key">Reconstruction Error</span><span class="inspect-val">${data.reconstruction_error != null ? data.reconstruction_error.toFixed(5) : 'N/A'}</span></div>
                <div class="inspect-row"><span class="inspect-key">Processing Time</span><span class="inspect-val">${data.processing_time_ms != null ? data.processing_time_ms.toFixed(1) + 'ms' : 'N/A'}</span></div>
            </div>
        `;
        this._addInspectHistory(printerName, data);
    }

    _addInspectHistory(printerName, data) {
        const entry = {
            time: new Date().toLocaleTimeString(),
            printer: printerName || 'Unknown',
            is_anomaly: data.is_anomaly,
            label: data.label,
            confidence: data.confidence
        };
        this._inspectHistory.unshift(entry);
        if (this._inspectHistory.length > 50) this._inspectHistory.pop();
        this._renderInspectHistory();
    }

    _renderInspectHistory() {
        const el = document.getElementById('inspectHistory');
        if (!el) return;
        if (this._inspectHistory.length === 0) {
            el.innerHTML = '<span class="inspect-history-empty">No records yet</span>';
            return;
        }
        el.innerHTML = this._inspectHistory.map(h => `
            <div class="inspect-history-item" onclick="manager._loadHistoryResult('${h.time}')">
                <div class="inspect-history-item-header">
                    <span class="inspect-history-time">${h.time} · ${h.printer}</span>
                    <span class="inspect-history-badge ${h.is_anomaly ? 'anomaly' : 'normal'}">${h.is_anomaly ? 'Anomaly' : 'Normal'}</span>
                </div>
                <div class="inspect-history-summary">${h.label || 'N/A'} · ${h.confidence != null ? h.confidence.toFixed(1) + '%' : 'N/A'}</div>
            </div>
        `).join('');
    }

    onInspectPrinterChange() {
        const sel = document.getElementById('inspectPrinterSelect');
        const btn = document.getElementById('btnInspectCapture');
        if (btn) btn.disabled = !sel || !sel.value;
    }

    switchInspectTab(tab) {
        this._inspectTab = tab;
        document.querySelectorAll('.inspect-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
        const snapPanel = document.getElementById('inspectSnapshotPanel');
        const uploadPanel = document.getElementById('inspectUploadPanel');
        if (snapPanel) snapPanel.style.display = tab === 'snapshot' ? '' : 'none';
        if (uploadPanel) uploadPanel.style.display = tab === 'upload' ? '' : 'none';
    }

    async inspectPageCapture() {
        const sel = document.getElementById('inspectPrinterSelect');
        const printerId = sel ? sel.value : '';
        if (!printerId) return;
        const preview = document.getElementById('inspectSnapshotPreview');
        const resultEl = document.getElementById('inspectPageResult');
        if (preview) preview.innerHTML = '<span class="inspect-preview-placeholder">⏳ Getting snapshot...</span>';
        if (resultEl) resultEl.innerHTML = '<div class="inspect-page-result-empty"><span>⏳ Recognizing...</span></div>';
        try {
            const snapRes = await fetch(`/api/printers/${printerId}/snapshot`);
            if (!snapRes.ok) {
                if (preview) preview.innerHTML = '<span class="inspect-preview-placeholder">❌ Cannot access camera feed</span>';
                return;
            }
            const blob = await snapRes.blob();
            const url = URL.createObjectURL(blob);
            if (preview) preview.innerHTML = `<img src="${url}" alt="Snapshot">`;
            const formData = new FormData();
            formData.append('image', blob, 'snapshot.jpg');
            const res = await fetch('/api/inspect/predict', { method: 'POST', body: formData });
            const data = await res.json();
            if (!data.success) {
                if (resultEl) resultEl.innerHTML = `<div class="inspect-page-result-empty"><span>❌ ${data.message || 'Recognition failed'}</span></div>`;
                return;
            }
            const printer = this.printers.find(p => p.id === printerId);
            if (resultEl) resultEl.innerHTML = this._buildInspectResultHTML(data);
            this._addInspectHistory(printer ? printer.name : printerId, data);
        } catch (e) {
            if (resultEl) resultEl.innerHTML = '<div class="inspect-page-result-empty"><span>❌ Network error</span></div>';
        }
    }

    async inspectPageUpload() {
        const input = document.getElementById('inspectFileInput');
        if (!input || !input.files || !input.files[0]) return;
        const file = input.files[0];
        const preview = document.getElementById('inspectUploadPreview');
        const resultEl = document.getElementById('inspectPageResult');
        const url = URL.createObjectURL(file);
        if (preview) preview.innerHTML = `<img src="${url}" alt="Uploaded image">`;
        if (resultEl) resultEl.innerHTML = '<div class="inspect-page-result-empty"><span>⏳ Recognizing...</span></div>';
        try {
            const formData = new FormData();
            formData.append('image', file);
            const res = await fetch('/api/inspect/predict', { method: 'POST', body: formData });
            const data = await res.json();
            if (!data.success) {
                if (resultEl) resultEl.innerHTML = `<div class="inspect-page-result-empty"><span>❌ ${data.message || 'Recognition failed'}</span></div>`;
                return;
            }
            if (resultEl) resultEl.innerHTML = this._buildInspectResultHTML(data);
            this._addInspectHistory('Uploaded image', data);
        } catch (e) {
            if (resultEl) resultEl.innerHTML = '<div class="inspect-page-result-empty"><span>❌ Network error</span></div>';
        }
    }

    _updateCVHealthDots() {
        const dots = document.querySelectorAll('.cv-health-dot');
        dots.forEach(dot => {
            if (this._cvHealthy) {
                dot.className = 'cv-health-dot cv-health-online';
                dot.title = 'CV Model Online';
            } else {
                dot.className = 'cv-health-dot cv-health-offline';
                dot.title = 'CV Model Offline';
            }
        });
    }

    async testCVLatency() {
        const el = document.getElementById('cvLatencyResult');
        if (el) el.innerHTML = '<span class="latency-testing">⏳ Testing...</span>';
        try {
            const t0 = performance.now();
            const res = await fetch('/api/inspect/latency');
            const t1 = performance.now();
            const data = await res.json();
            const totalMs = (t1 - t0).toFixed(1);
            if (data.success) {
                const rtt = data.rtt_ms != null ? data.rtt_ms.toFixed(1) : 'N/A';
                const cls = data.rtt_ms < 10 ? 'latency-good' : data.rtt_ms < 50 ? 'latency-warn' : 'latency-slow';
                el.innerHTML = `
                    <div class="latency-result ${cls}">
                        <span class="latency-dot">●</span>
                        <span>Server latency <strong>${rtt} ms</strong></span>
                    </div>
                    <div class="latency-meta">
                        <span>Total round-trip time: ${totalMs} ms</span>
                        <span>${data.message || 'pong'}</span>
                    </div>
                `;
            } else {
                el.innerHTML = `<div class="latency-result latency-offline"><span class="latency-dot">●</span><span>${data.message || 'Test failed'}</span></div>`;
            }
        } catch (e) {
            if (el) el.innerHTML = '<div class="latency-result latency-offline"><span class="latency-dot">●</span><span>Network error</span></div>';
        }
    }

    _buildInspectResultHTML(data) {
        const anomalyClass = data.is_anomaly ? 'inspect-card-anomaly' : 'inspect-card-normal';
        const anomalyText = data.is_anomaly ? '⚠️ Anomaly' : '✅ Normal';
        return `
            <div class="inspect-grid ${anomalyClass}">
                <div class="inspect-header">
                    <span class="inspect-label-text">${data.label || 'N/A'}</span>
                    <span class="inspect-anomaly-badge">${anomalyText}</span>
                </div>
                <div class="inspect-row">
                    <span class="inspect-key">Confidence</span>
                    <span class="inspect-val">${data.confidence != null ? data.confidence.toFixed(1) + '%' : 'N/A'}</span>
                </div>
                <div class="inspect-row">
                    <span class="inspect-key">Reconstruction Error</span>
                    <span class="inspect-val">${data.reconstruction_error != null ? data.reconstruction_error.toFixed(5) : 'N/A'}</span>
                </div>
                <div class="inspect-row">
                    <span class="inspect-key">Threshold</span>
                    <span class="inspect-val">${data.threshold != null ? data.threshold.toFixed(4) : 'N/A'}</span>
                </div>
                ${data.quality ? `
                <div class="inspect-row">
                    <span class="inspect-key">Sharpness</span>
                    <span class="inspect-val">${data.quality.sharpness != null ? data.quality.sharpness.toFixed(1) : 'N/A'}</span>
                </div>
                <div class="inspect-row">
                    <span class="inspect-key">Edge Density</span>
                    <span class="inspect-val">${data.quality.edge_density != null ? data.quality.edge_density.toFixed(2) : 'N/A'}</span>
                </div>
                <div class="inspect-row">
                    <span class="inspect-key">Avg Brightness</span>
                    <span class="inspect-val">${data.quality.mean_brightness != null ? data.quality.mean_brightness.toFixed(1) : 'N/A'}</span>
                </div>
                ` : ''}
                <div class="inspect-row">
                    <span class="inspect-key">Processing Time</span>
                    <span class="inspect-val">${data.processing_time_ms != null ? data.processing_time_ms.toFixed(1) + 'ms' : 'N/A'}</span>
                </div>
            </div>
        `;
    }

    // ==================== File Management ====================

    renderFileManager() {
        this._selectedFile = null;
        this._fileTab = this._fileTab || 'storage';
        const allPrinters = this.printers;
        const select = document.getElementById('fmPrinterSelect');
        if (select) {
            select.innerHTML = '<option value="">' + t('file_manager.select_printer') + '</option>' +
                allPrinters.map(p => `<option value="${p.id}">${this.escapeHtml(p.name)} (${p.model})</option>`).join('');
            select.onchange = () => {
                this._selectedFmPrinter = select.value;
                this._updateFmPrinterStatus(select.value);
                document.getElementById('uploadBtn').disabled = !this._selectedFile;
                document.getElementById('uploadDirectBtn').disabled = !select.value || !this._selectedFile;
                if (select.value && this._fileTab === 'printer') {
                    this.loadPrinterFiles(select.value);
                }
                if (this._fileTab === 'storage') {
                    this.loadStorageFiles();
                }
            };
            if (select.value) {
                this._updateFmPrinterStatus(select.value);
            }
        }

        this.switchFileTab(this._fileTab);
        this.loadStorageFiles();

        const uploadZone = document.getElementById('uploadZone');
        const fileInput = document.getElementById('fileInput');
        if (uploadZone && fileInput) {
            uploadZone.onclick = () => fileInput.click();
            uploadZone.ondragover = (e) => { e.preventDefault(); uploadZone.classList.add('dragover'); };
            uploadZone.ondragleave = () => uploadZone.classList.remove('dragover');
            uploadZone.ondrop = (e) => {
                e.preventDefault();
                uploadZone.classList.remove('dragover');
                if (e.dataTransfer.files.length > 0) {
                    this.handleFileSelect(e.dataTransfer.files[0]);
                }
            };
            fileInput.onchange = () => {
                if (fileInput.files.length > 0) {
                    this.handleFileSelect(fileInput.files[0]);
                }
            };
        }
    }

    _updateFmPrinterStatus(printerId) {
        const statusEl = document.getElementById('fmPrinterStatus');
        if (!statusEl) return;
        if (!printerId) {
            statusEl.textContent = '';
            statusEl.className = 'fm-printer-status';
            return;
        }
        const printer = this.printers.find(p => p.id === printerId);
        if (printer) {
            const isOnline = printer.status !== 'offline';
            statusEl.textContent = isOnline ? 'Online' : 'Offline';
            statusEl.className = 'fm-printer-status ' + (isOnline ? 'online' : 'offline');
        }
    }

    handleFileSelect(file) {
        const validExts = ['.gcode', '.3mf', '.gcode.3mf'];
        const ext = '.' + file.name.split('.').slice(1).join('.');
        if (!validExts.some(v => file.name.endsWith(v))) {
            this.showToast('Unsupported file format. Please select .gcode / .3mf / .gcode.3mf files', 'error');
            return;
        }
        if (file.size > 200 * 1024 * 1024) {
            this.showToast('File size exceeds 200MB limit', 'error');
            return;
        }
        this._selectedFile = file;
        document.getElementById('uploadBtn').disabled = !this._selectedFile;
        document.getElementById('uploadDirectBtn').disabled = !document.getElementById('fmPrinterSelect').value || !this._selectedFile;
        const zone = document.getElementById('uploadZone');
        zone.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width:48px;height:48px;margin-bottom:12px;color:var(--green);">
                <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
            <p style="color:var(--green);">${this.escapeHtml(file.name)}</p>
            <span>${(file.size / 1024 / 1024).toFixed(2)} MB · Click to reselect</span>
        `;
    }

    _showUploadProgress() {
        const el = document.getElementById('uploadProgress');
        el.style.display = 'block';
        document.getElementById('uploadProgressFill').style.width = '0%';
        document.getElementById('uploadProgressPercent').textContent = '0%';
        document.getElementById('uploadProgressLabel').textContent = 'Preparing upload...';
        document.getElementById('uploadProgressSize').textContent = '0 / 0 MB';
        document.getElementById('uploadProgressSpeed').textContent = '';
    }

    _updateUploadProgress(loaded, total, label) {
        const percent = total > 0 ? Math.round((loaded / total) * 100) : 0;
        document.getElementById('uploadProgressFill').style.width = percent + '%';
        document.getElementById('uploadProgressPercent').textContent = percent + '%';
        document.getElementById('uploadProgressLabel').textContent = label;
        const loadedMB = (loaded / 1024 / 1024).toFixed(1);
        if (total > 0) {
            const totalMB = (total / 1024 / 1024).toFixed(1);
            document.getElementById('uploadProgressSize').textContent = `${loadedMB} / ${totalMB} MB`;
        } else {
            document.getElementById('uploadProgressSize').textContent = `${loadedMB} MB`;
        }
        if (this._uploadStartTime && loaded > 0) {
            const elapsed = (Date.now() - this._uploadStartTime) / 1000;
            const speed = loaded / elapsed;
            const speedStr = speed > 1024 * 1024
                ? `${(speed / 1024 / 1024).toFixed(1)} MB/s`
                : `${(speed / 1024).toFixed(0)} KB/s`;
            document.getElementById('uploadProgressSpeed').textContent = speedStr;
        }
    }

    _finishUploadProgress(success, message) {
        document.getElementById('uploadProgressFill').style.width = success ? '100%' : '0%';
        document.getElementById('uploadProgressPercent').textContent = success ? '100%' : 'Failed';
        document.getElementById('uploadProgressLabel').textContent = message;
        document.getElementById('uploadProgressSpeed').textContent = '';
        setTimeout(() => {
            document.getElementById('uploadProgress').style.display = 'none';
        }, 3000);
    }

    _xhrUpload(url, formData, onSuccess) {
        this._uploadStartTime = Date.now();
        this._showUploadProgress();

        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);

        xhr.upload.addEventListener('progress', (e) => {
            if (e.lengthComputable) {
                this._updateUploadProgress(e.loaded, e.total, 'Uploading...');
            }
        });

        xhr.addEventListener('load', () => {
            try {
                const result = JSON.parse(xhr.responseText);
                if (result.success) {
                    this._updateUploadProgress(this._selectedFile.size, this._selectedFile.size, 'Upload complete');
                    this._finishUploadProgress(true, t('toast.upload_successful'));
                    this.showToast(result.message || t('toast.upload_successful'), 'success');
                    if (onSuccess) onSuccess(result);
                } else {
                    this._finishUploadProgress(false, t('toast.upload_failed') + ': ' + (result.message || t('toast.unknown_error')));
                    this.showToast(t('toast.upload_failed') + ': ' + (result.message || t('toast.unknown_error')), 'error');
                }
            } catch (e) {
                this._finishUploadProgress(false, 'Response parse failed');
                this.showToast('Response parse failed', 'error');
            }
        });

        xhr.addEventListener('error', () => {
            this._finishUploadProgress(false, t('toast.network_error'));
            this.showToast(t('toast.upload_failed') + ': ' + t('toast.network_error'), 'error');
        });

        xhr.addEventListener('abort', () => {
            this._finishUploadProgress(false, t('misc.cancelled'));
        });

        xhr.send(formData);
        return xhr;
    }

    uploadFile() {
        const printerId = document.getElementById('fmPrinterSelect').value;
        if (!printerId || !this._selectedFile) return;

        const formData = new FormData();
        formData.append('file', this._selectedFile);

        document.getElementById('uploadBtn').disabled = true;
        document.getElementById('uploadDirectBtn').disabled = true;

        this._xhrUpload(`/api/printers/${printerId}/upload`, formData, () => {
            this.loadPrinterFiles(printerId);
        });
    }

    uploadToStorage() {
        if (!this._selectedFile) return;

        const formData = new FormData();
        formData.append('file', this._selectedFile);

        document.getElementById('uploadBtn').disabled = true;
        document.getElementById('uploadDirectBtn').disabled = true;

        this._xhrUpload('/api/storage/upload', formData, () => {
            this.loadStorageFiles();
            this._selectedFile = null;
            const zone = document.getElementById('uploadZone');
            zone.innerHTML = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width:48px;height:48px;margin-bottom:12px;opacity:0.5;">
                    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                </svg>
                <p>Drag files here or click to upload</p>
                <span>Max 200MB</span>
            `;
            document.getElementById('uploadBtn').disabled = true;
            document.getElementById('uploadDirectBtn').disabled = true;
        });
    }

    switchFileTab(tab) {
        this._fileTab = tab;
        document.querySelectorAll('.fm-tab-btn').forEach(b => b.classList.remove('active'));
        const activeBtn = document.querySelector(`.fm-tab-btn[data-tab="${tab}"]`);
        if (activeBtn) activeBtn.classList.add('active');
        document.getElementById('storageTab').style.display = tab === 'storage' ? 'block' : 'none';
        document.getElementById('printerTab').style.display = tab === 'printer' ? 'block' : 'none';
        if (tab === 'printer') {
            const printerId = document.getElementById('fmPrinterSelect').value;
            if (printerId) {
                this.loadPrinterFiles(printerId);
            }
        }
    }

    async loadStorageFiles() {
        try {
            const res = await fetch('/api/storage/files');
            const files = await res.json();
            this.renderStorageFiles(files);
        } catch (e) {
            document.getElementById('storageFileList').innerHTML = `
                <div class="empty-state"><p>${t('file_manager.load_failed')}</p><span>${e.message}</span></div>
            `;
        }
    }

    renderStorageFiles(files) {
        const container = document.getElementById('storageFileList');
        if (!files || files.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
                    <p>${t('file_manager.no_files')}</p>
                    <span>${t('file_manager.no_files_hint')}</span>
                </div>
            `;
            return;
        }
        container.innerHTML = files.map((f, i) => {
            const ext = f.ext.replace('.', '').toUpperCase();
            const icon = ext === 'GCODE' ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>` :
                `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
            const modified = new Date(f.modified * 1000).toLocaleString();
            return `
                <div class="fm-file-item">
                    <div class="fm-file-icon">${icon}</div>
                    <div class="fm-file-info">
                        <div class="fm-file-name" title="${this.escapeHtml(f.name)}">${this.escapeHtml(f.name)}</div>
                        <div class="fm-file-ext">${ext} · ${f.size_mb} MB · ${modified}</div>
                    </div>
                    <div class="fm-file-actions">
                        <button class="btn btn-sm btn-primary" onclick="manager.sendToPrinter('${this.escapeJs(f.name)}')" title="${t('file_manager.send_to_printer')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="5 12 12 5 19 12"/></svg>
                        </button>
                        <button class="btn btn-sm btn-success" onclick="manager.startPrintFromStorage('${this.escapeJs(f.name)}')" title="${t('file_manager.send_print')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                        </button>
                        <button class="btn btn-sm btn-primary" onclick="manager.quickPrintFromStorage('${this.escapeJs(f.name)}')" title="${t('file_manager.quick_print')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:8px;height:8px;margin-left:-2px;"><polyline points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                        </button>
                        <button class="btn btn-sm btn-danger" onclick="manager.deleteStorageFile('${this.escapeJs(f.name)}')" title="${t('dashboard.delete')}">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                        </button>
                    </div>
                </div>
            `;
        }).join('');
    }

    async sendToPrinter(filename) {
        const printerId = document.getElementById('fmPrinterSelect').value;
        if (!printerId) {
            this.showToast(t('ops.select_target_printer'), 'error');
            return;
        }
        try {
            const res = await fetch('/api/storage/send-to-printer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename, printer_id: printerId }),
            });
            const result = await res.json();
            if (result.success) {
                this.showToast(`Sent ${filename} to printer`, 'success');
            } else {
                this.showToast('Send failed: ' + (result.message || 'Unknown error'), 'error');
            }
        } catch (e) {
            this.showToast('Send failed: Network error', 'error');
        }
    }

    async startPrintFromStorage(filename) {
        const printerId = document.getElementById('fmPrinterSelect').value;
        if (!printerId) {
            this.showToast(t('ops.select_target_printer'), 'error');
            return;
        }
        this._amsPrintPrinterId = printerId;
        this._amsPrintFilename = filename;
        this._amsPrintFromStorage = true;
        this.showAmsMappingModal(printerId, filename);
    }

    async quickPrintFromStorage(filename) {
        const printerId = document.getElementById('fmPrinterSelect').value;
        if (!printerId) {
            this.showToast(t('ops.select_target_printer'), 'error');
            return;
        }
        try {
            const res = await fetch('/api/storage/print', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    filename,
                    printer_id: printerId,
                    plate_number: 1,
                    use_ams: true,
                    ams_mapping: null,
                    flow_calibration: true,
                }),
            });
            const result = await res.json();
            if (result.success) {
                this.showToast(`Sent and printing: ${filename}`, 'success');
            } else {
                this.showToast(t('toast.failed') + ': ' + (result.message || t('toast.unknown_error')), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.failed') + ': ' + t('toast.network_error'), 'error');
        }
    }

    async deleteStorageFile(filename) {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.delete_server_file', filename)))) return;
        try {
            const res = await fetch(`/api/storage/files/${encodeURIComponent(filename)}`, {
                method: 'DELETE',
            });
            const result = await res.json();
            if (result.success) {
                this.showToast('Server file deleted', 'success');
                this.loadStorageFiles();
            } else {
                this.showToast('Delete failed: ' + (result.message || 'Unknown error'), 'error');
            }
        } catch (e) {
            this.showToast('Delete failed: Network error', 'error');
        }
    }

    async loadPrinterFiles(printerId) {
        try {
            const res = await fetch(`/api/printers/${printerId}/files`);
            const files = await res.json();
            this.renderFileList(files, printerId);
        } catch (e) {
            document.getElementById('fmFileList').innerHTML = `
                <div class="empty-state"><p>${t('file_manager.load_failed')}</p><span>${e.message}</span></div>
            `;
        }
    }

    renderFileList(files, printerId) {
        const container = document.getElementById('fmFileList');
        if (!files || files.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
                    <p>No files on printer</p>
                    <span>Upload .gcode or .3mf files to printer</span>
                </div>
            `;
            return;
        }
        container.innerHTML = files.map(f => {
            const ext = f.split('.').slice(-1)[0].toUpperCase();
            const isGcode = f.endsWith('.gcode') || f.endsWith('.gcode.3mf');
            const icon = isGcode ? '📄' : '📦';
            return `
                <div class="fm-file-item">
                    <div class="fm-file-icon">${icon}</div>
                    <div class="fm-file-info">
                        <div class="fm-file-name" title="${this.escapeHtml(f)}">${this.escapeHtml(f)}</div>
                        <div class="fm-file-ext">${ext}</div>
                    </div>
                    <div class="fm-file-actions">
                        <button class="btn btn-sm btn-success" onclick="manager.startPrint('${printerId}', '${this.escapeJs(f)}')" title="Print (set parameters)">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                        </button>
                        <button class="btn btn-sm btn-primary" onclick="manager.quickPrint('${printerId}', '${this.escapeJs(f)}')" title="Quick print (default parameters)">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:8px;height:8px;margin-left:-2px;"><polyline points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                        </button>
                        <button class="btn btn-sm btn-danger" onclick="manager.deleteFile('${printerId}', '${this.escapeJs(f)}')" title="Delete">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                        </button>
                    </div>
                </div>
            `;
        }).join('');
    }

    async startPrint(printerId, filename) {
        this._amsPrintPrinterId = printerId;
        this._amsPrintFilename = filename;
        this._amsPrintFromStorage = false;
        this.showAmsMappingModal(printerId, filename);
    }

    showAmsMappingModal(printerId, filename) {
        document.getElementById('amsFilename').textContent = filename;
        document.getElementById('amsPlateNumber').value = 1;
        document.getElementById('amsUseAms').checked = true;
        document.getElementById('amsFlowCalibration').checked = true;

        const printer = this.printers.find(p => p.id === printerId);
        const traysContainer = document.getElementById('amsMappingTrays');
        if (printer && printer.ams_units && printer.ams_units.length > 0) {
            let html = '<div class="ams-tray-grid">';
            printer.ams_units.forEach((tray, idx) => {
                const trayNum = tray.tray_id || (idx + 1);
                html += `
                    <div class="ams-tray-item">
                        <div class="ams-tray-swatch" style="background:${tray.color || '#CCC'};"></div>
                        <div class="ams-tray-info">
                            <span class="ams-tray-id">Slot ${trayNum}</span>
                            <span class="ams-tray-mat">${this.escapeHtml(tray.material || '?')}</span>
                        </div>
                        <select class="form-input ams-tray-select" data-tray="${trayNum}" style="width:70px;padding:4px 8px;font-size:12px;">
                            <option value="0">Not used</option>`;
                for (let i = 1; i <= 4; i++) {
                    html += `<option value="${i}" ${i === idx + 1 ? 'selected' : ''}>Filament ${i}</option>`;
                }
                html += `</select></div>`;
            });
            html += '</div>';
            html += '<span style="font-size:11px;color:var(--text-muted);">Map AMS slots to filament numbers in G-code</span>';
            traysContainer.innerHTML = html;
        } else {
            traysContainer.innerHTML = '<div class="empty-state" style="padding:12px;"><p>No AMS data</p><span>This printer may not have AMS installed</span></div>';
        }
        document.getElementById('amsMappingModal').classList.add('active');
    }

    async quickPrint(printerId, filename) {
        this.showToast('Starting print...', 'info');
        try {
            const url = `/api/printers/${printerId}/print`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    filename,
                    printer_id: printerId,
                    plate_number: 1,
                    use_ams: true,
                    ams_mapping: null,
                    flow_calibration: true,
                }),
            });
            const result = await res.json();
            if (result.success) {
                this.showToast(`Print started: ${filename}`, 'success');
            } else {
                this.showToast('Start failed: ' + (result.message || 'Unknown error'), 'error');
            }
        } catch (e) {
            this.showToast('Start failed: Network error', 'error');
        }
    }

    async confirmStartPrint() {
        const printerId = this._amsPrintPrinterId;
        const filename = this._amsPrintFilename;
        const fromStorage = this._amsPrintFromStorage;
        if (!printerId || !filename) return;

        const plateNumber = parseInt(document.getElementById('amsPlateNumber').value) || 1;
        const useAms = document.getElementById('amsUseAms').checked;
        const flowCalibration = document.getElementById('amsFlowCalibration').checked;

        const traySelects = document.querySelectorAll('.ams-tray-select');
        const amsMapping = [];
        traySelects.forEach(sel => {
            const val = parseInt(sel.value);
            if (val > 0) amsMapping.push(val);
        });

        const confirmBtn = document.getElementById('amsConfirmBtn');
        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Starting...';
        }

        try {
            const url = fromStorage
                ? '/api/storage/print'
                : `/api/printers/${printerId}/print`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    filename,
                    printer_id: fromStorage ? printerId : undefined,
                    plate_number: plateNumber,
                    use_ams: useAms,
                    ams_mapping: amsMapping.length > 0 ? amsMapping : null,
                    flow_calibration: flowCalibration,
                }),
            });
            const result = await res.json();
            if (result.success) {
                this.showToast(`Start printing: ${filename}`, 'success');
                closeAmsMappingModal();
            } else {
                this.showToast('Start failed: ' + (result.message || 'Unknown error'), 'error');
            }
        } catch (e) {
            this.showToast('Start failed: Network error', 'error');
        } finally {
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.textContent = 'Start Print';
            }
        }
    }

    async deleteFile(printerId, filename) {
        if (!(await this.showConfirm(t('confirm.title_delete'), t('confirm.delete_file', filename)))) return;
        try {
            const res = await fetch(`/api/printers/${printerId}/files/${encodeURIComponent(filename)}`, {
                method: 'DELETE',
            });
            const result = await res.json();
            if (result.success) {
                this.showToast(`Deleted: ${filename}`, 'success');
                this.loadPrinterFiles(printerId);
            } else {
                this.showToast('Delete failed: ' + (result.message || 'Unknown error'), 'error');
            }
        } catch (e) {
            this.showToast('Delete failed: Network error', 'error');
        }
    }

    refreshFiles() {
        if (this._fileTab === 'printer') {
            const printerId = document.getElementById('fmPrinterSelect').value;
            if (printerId) {
                this.loadPrinterFiles(printerId);
            }
        } else {
            this.loadStorageFiles();
        }
    }

    // ==================== Competition Tools ====================

    async refreshDrives() {
        const select = document.getElementById('compDriveSelect');
        const info = document.getElementById('compDriveInfo');
        select.innerHTML = '<option value="">Detecting...</option>';
        try {
            const res = await fetch('/api/competition/drives');
            const data = await res.json();
            if (!data.success || !data.drives || data.drives.length === 0) {
                select.innerHTML = '<option value="">No SD card detected</option>';
                info.style.display = 'none';
                return;
            }
            select.innerHTML = '<option value="">Select SD card...</option>';
            data.drives.forEach(d => {
                const opt = document.createElement('option');
                opt.value = d.DeviceID + '\\';
                opt.textContent = `${d.DeviceID} ${d.VolumeName || 'SD Card'} (${d.FreeSpaceGB} GB free / ${d.SizeGB} GB)`;
                select.appendChild(opt);
            });
            select.onchange = () => {
                const sel = select.options[select.selectedIndex];
                if (select.value) {
                    info.style.display = 'block';
                    info.textContent = sel.textContent;
                } else {
                    info.style.display = 'none';
                }
                this._updateExportBtn();
            };
        } catch (e) {
            select.innerHTML = '<option value="">Detection failed, please retry</option>';
        }
    }

    async loadCompFiles() {
        const container = document.getElementById('compFileList');
        try {
            const res = await fetch('/api/storage/files');
            const files = await res.json();
            if (!Array.isArray(files) || files.length === 0) {
                container.innerHTML = '<span class="text-muted">Server has no files</span>';
                return;
            }
            container.innerHTML = '';
            files.forEach(f => {
                const div = document.createElement('label');
                div.className = 'comp-file-item';
                const sizeMB = (f.size / 1024 / 1024).toFixed(1);
                div.innerHTML = `
                    <input type="checkbox" value="${this._escapeHtml(f.name)}" onchange="manager._updateExportBtn()">
                    <span>${this._escapeHtml(f.name)}</span>
                    <span class="file-size">${sizeMB} MB</span>
                `;
                container.appendChild(div);
            });
        } catch (e) {
            container.innerHTML = '<span class="text-muted">Load failed</span>';
        }
    }

    _updateExportBtn() {
        const drive = document.getElementById('compDriveSelect').value;
        const checked = document.querySelectorAll('#compFileList input[type="checkbox"]:checked');
        const btn = document.getElementById('compExportBtn');
        btn.disabled = !drive || checked.length === 0;
    }

    toggleAllCompFiles() {
        const checkboxes = document.querySelectorAll('#compFileList input[type="checkbox"]');
        const allChecked = Array.from(checkboxes).every(cb => cb.checked);
        checkboxes.forEach(cb => { cb.checked = !allChecked; });
        this._updateExportBtn();
    }

    async exportToSD() {
        const drive = document.getElementById('compDriveSelect').value;
        const checkboxes = document.querySelectorAll('#compFileList input[type="checkbox"]:checked');
        const filenames = Array.from(checkboxes).map(cb => cb.value);
        const resultEl = document.getElementById('compExportResult');
        const btn = document.getElementById('compExportBtn');

        const targetPath = this._getExportPathSetting();

        btn.disabled = true;
        btn.textContent = 'Exporting...';
        resultEl.style.display = 'block';
        resultEl.className = 'comp-export-result';
        resultEl.innerHTML = 'Exporting files to SD card...';

        try {
            const res = await fetch('/api/competition/export', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ drive, filenames, target_path: targetPath }),
            });
            const data = await res.json();
            if (data.success) {
                let html = `<strong>${data.message}</strong> (${data.total_size_mb} MB)`;
                if (data.copied.length > 0) {
                    html += '<ul class="result-list">';
                    data.copied.forEach(f => {
                        html += `<li>✓ ${f.name} (${f.size_mb} MB)</li>`;
                    });
                    html += '</ul>';
                }
                if (data.failed.length > 0) {
                    html += '<ul class="result-list">';
                    data.failed.forEach(f => {
                        html += `<li>✗ ${f.name}: ${f.reason}</li>`;
                    });
                    html += '</ul>';
                }
                resultEl.innerHTML = html;
                resultEl.className = 'comp-export-result success';
                resultEl.innerHTML += `<p style="margin-top:8px;font-size:11px;">Files exported to: ${data.export_dir}</p>`;
                this.showToast(t('toast.export_done'), 'success');
            } else {
                resultEl.innerHTML = `Export failed: ${data.message}`;
                resultEl.className = 'comp-export-result error';
                this.showToast('Export failed', 'error');
            }
        } catch (e) {
            resultEl.innerHTML = 'Export failed: Network error';
            resultEl.className = 'comp-export-result error';
            this.showToast('Export failed', 'error');
        }
        btn.disabled = false;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Export to SD Card`;
    }

    async runHealthCheck() {
        const resultEl = document.getElementById('compHealthResult');
        const btn = document.getElementById('compHealthBtn');
        btn.disabled = true;
        resultEl.innerHTML = 'Checking...';
        try {
            const res = await fetch('/api/competition/health');
            const data = await res.json();
            let html = `<p style="margin-bottom:8px;"><strong>Printers:</strong> ${data.healthy_printers}/${data.total_printers} healthy | <strong>Server files:</strong> ${data.storage_files} files</p>`;
            data.printers.forEach(p => {
                const statusClass = p.healthy ? 'healthy' : 'unhealthy';
                const statusText = p.healthy ? 'Healthy' : 'Unhealthy';
                html += `<div class="health-item">
                    <span class="health-status ${statusClass}"></span>
                    <span>${p.name}</span>
                    <span class="health-detail">${statusText}${p.issues.length > 0 ? ': ' + p.issues.join(', ') : ''}</span>
                </div>`;
            });
            resultEl.innerHTML = html;
        } catch (e) {
            resultEl.innerHTML = 'Check failed: Network error';
        }
        btn.disabled = false;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>Start Check`;
    }

    saveChecklist() {
        const checkboxes = document.querySelectorAll('#compChecklist input[type="checkbox"]');
        const state = [];
        checkboxes.forEach((cb, i) => { state.push(cb.checked); });
        try {
            localStorage.setItem('xploreprint_checklist', JSON.stringify(state));
        } catch (e) { /* ignore */ }
    }

    loadChecklist() {
        try {
            const state = JSON.parse(localStorage.getItem('xploreprint_checklist'));
            if (!state) return;
            const checkboxes = document.querySelectorAll('#compChecklist input[type="checkbox"]');
            checkboxes.forEach((cb, i) => {
                if (i < state.length) cb.checked = state[i];
            });
        } catch (e) { /* ignore */ }
    }

    _escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // ==================== Toolbox ====================

    _toolboxCurrentPath = '/';

    _getDefaultToolboxTree() {
        return {
            type: 'folder',
            name: 'Root Directory',
            children: [
                {
                    type: 'folder',
                    name: 'Printers',
                    children: [
                        { type: 'link', name: 'Bambu Wiki - H2S', url: 'https://wiki.bambulab.com/zh/h2s' },
                        { type: 'link', name: 'Bambu Wiki - P2P', url: 'https://wiki.bambulab.com/zh/p2s' },
                        { type: 'link', name: 'Bambu Wiki - A1', url: 'https://wiki.bambulab.com/zh/a1' },
                        { type: 'link', name: 'Bambu Wiki - P1P/P1S', url: 'https://wiki.bambulab.com/zh/p1' },
                        { type: 'link', name: 'Bambu Wiki - X1', url: 'https://wiki.bambulab.com/zh/x1' },
                    ]
                }
            ]
        };
    }

    _getToolboxTree() {
        try {
            const saved = localStorage.getItem('xploreprint_toolbox_tree');
            if (saved) {
                const tree = JSON.parse(saved);
                return tree && tree.type === 'folder' ? tree : null;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    _saveToolboxTree(tree) {
        try {
            localStorage.setItem('xploreprint_toolbox_tree', JSON.stringify(tree));
        } catch (e) { /* ignore */ }
    }

    _ensureToolboxTree() {
        let tree = this._getToolboxTree();
        if (!tree) {
            tree = this._getDefaultToolboxTree();
            this._saveToolboxTree(tree);
        }
        return tree;
    }

    _findFolderByPath(tree, path) {
        if (path === '/' || path === '') return tree;
        const parts = path.split('/').filter(p => p);
        let current = tree;
        for (const part of parts) {
            if (!current.children) return null;
            const found = current.children.find(c => c.type === 'folder' && c.name === part);
            if (!found) return null;
            current = found;
        }
        return current;
    }

    _pathToFolder(path) {
        const parts = path.split('/').filter(p => p);
        if (parts.length === 0) return 'Root Directory';
        return parts[parts.length - 1];
    }

    renderToolbox() {
        const tree = this._ensureToolboxTree();
        const folder = this._findFolderByPath(tree, this._toolboxCurrentPath);
        if (!folder) {
            this._toolboxCurrentPath = '/';
            return this.renderToolbox();
        }

        this._renderToolboxBreadcrumb();
        document.getElementById('toolboxLinkFolder').value = this._toolboxCurrentPath || '/';

        const container = document.getElementById('toolboxGrid');
        const query = (document.getElementById('toolboxSearch')?.value || '').trim().toLowerCase();
        container.innerHTML = '';

        const items = folder.children || [];
        const filtered = query
            ? this._searchToolboxItems(tree, query)
            : items;

        if (query) {
            this._renderToolboxBreadcrumbSearch(query);
        }

        if (filtered.length === 0) {
            container.innerHTML = `<div class="toolbox-empty">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width:48px;height:48px;margin:0 auto 12px;">
                    <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
                ${query ? 'No matching results' : 'This folder is empty'}
            </div>`;
            return;
        }

        const sorted = [...filtered].sort((a, b) => {
            if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
            return a.name.localeCompare(b.name);
        });

        sorted.forEach((item) => {
            const div = document.createElement('div');
            div.className = 'toolbox-item' + (item.type === 'folder' ? ' folder' : '');

            let iconHtml = '';
            if (item.type === 'folder') {
                const count = (item.children || []).length;
                iconHtml = `<div class="toolbox-item-icon folder">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:20px;height:20px;"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
                </div>`;
                div.onclick = () => this.enterToolboxFolder(this._toolboxCurrentPath + (this._toolboxCurrentPath === '/' ? '' : '/') + item.name);
            } else {
                const isWiki = item.name.toLowerCase().includes('wiki');
                const iconClass = isWiki ? 'wiki' : 'link';
                const initial = (item.name.match(/[A-Za-z\u4e00-\u9fff]/) || ['T'])[0];
                iconHtml = `<div class="toolbox-item-icon ${iconClass}">${initial}</div>`;
                div.style.cursor = 'pointer';
                div.onclick = () => window.open(item.url, '_blank');
            }

            const subText = item.type === 'folder'
                ? `${(item.children || []).length} items`
                : (item.url || '').replace(/^https?:\/\//, '').replace(/^www\./, '');

            div.innerHTML = `
                ${iconHtml}
                <div class="toolbox-item-info">
                    <div class="toolbox-item-name">${this._escapeHtml(item.name)}</div>
                    <div class="toolbox-item-sub">${this._escapeHtml(subText)}</div>
                </div>
                <div class="toolbox-item-actions" onclick="event.stopPropagation();">
                    <button class="toolbox-item-delete" title="Delete" onclick="manager.deleteToolboxItem('${this._escapeHtml(item.name)}')">×</button>
                </div>
            `;
            container.appendChild(div);
        });
    }

    _searchToolboxItems(tree, query) {
        const results = [];
        const walk = (node, path) => {
            if (!node || !node.children) return;
            for (const child of node.children) {
                const childPath = path + '/' + child.name;
                if (child.name.toLowerCase().includes(query) || (child.url && child.url.toLowerCase().includes(query))) {
                    results.push({ ...child, _path: childPath });
                }
                if (child.type === 'folder') {
                    walk(child, childPath);
                }
            }
        };
        walk(tree, '');
        return results;
    }

    _renderToolboxBreadcrumb() {
        const container = document.getElementById('toolboxBreadcrumb');
        const parts = this._toolboxCurrentPath.split('/').filter(p => p);
        let html = '';
        let accumulated = '';
        html += `<span class="breadcrumb-item${this._toolboxCurrentPath === '/' ? ' current' : ''}" data-path="/" onclick="manager.enterToolboxFolder('/')">Root</span>`;
        for (const part of parts) {
            accumulated += '/' + part;
            html += `<span class="breadcrumb-sep">/</span>`;
            const isLast = accumulated === this._toolboxCurrentPath;
            html += `<span class="breadcrumb-item${isLast ? ' current' : ''}" data-path="${accumulated}" onclick="manager.enterToolboxFolder('${accumulated}')">${this._escapeHtml(part)}</span>`;
        }
        container.innerHTML = html;
    }

    _renderToolboxBreadcrumbSearch(query) {
        const container = document.getElementById('toolboxBreadcrumb');
        container.innerHTML = `<span class="breadcrumb-item current">Search: "${this._escapeHtml(query)}"</span>
            <span class="breadcrumb-item" onclick="manager.clearToolboxSearch()" style="color:var(--accent-blue);">✕ Clear</span>`;
    }

    enterToolboxFolder(path) {
        this._toolboxCurrentPath = path;
        document.getElementById('toolboxSearch').value = '';
        this.renderToolbox();
    }

    onToolboxSearch() {
        this.renderToolbox();
    }

    clearToolboxSearch() {
        document.getElementById('toolboxSearch').value = '';
        this.renderToolbox();
    }

    openAddToolboxLinkModal() {
        document.getElementById('toolboxLinkFolder').value = this._toolboxCurrentPath || '/';
        document.getElementById('toolboxLinkModal').classList.add('active');
    }

    addToolboxLink(event) {
        if (event) event.preventDefault();
        const name = document.getElementById('toolboxLinkName').value.trim();
        let url = document.getElementById('toolboxLinkUrl').value.trim();
        const folderPath = document.getElementById('toolboxLinkFolder').value;

        if (!name || !url) {
            this.showToast('Please fill in name and link', 'error');
            return;
        }
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            url = 'https://' + url;
        }

        const tree = this._ensureToolboxTree();
        const folder = this._findFolderByPath(tree, folderPath);
        if (!folder) {
            this.showToast('Target folder does not exist', 'error');
            return;
        }
        if (!folder.children) folder.children = [];

        const exists = folder.children.some(c => c.type === 'link' && c.name === name);
        if (exists) {
            this.showToast('Name already exists', 'error');
            return;
        }

        folder.children.push({ type: 'link', name, url });
        this._saveToolboxTree(tree);
        this.renderToolbox();
        closeToolboxLinkModal();
        this.showToast('Added successfully', 'success');
    }

    createToolboxFolder() {
        const name = prompt('Enter folder name:');
        if (!name || !name.trim()) return;
        const trimmed = name.trim();

        const tree = this._ensureToolboxTree();
        const folder = this._findFolderByPath(tree, this._toolboxCurrentPath);
        if (!folder) return;
        if (!folder.children) folder.children = [];

        const exists = folder.children.some(c => c.type === 'folder' && c.name === trimmed);
        if (exists) {
            this.showToast('Folder already exists', 'error');
            return;
        }

        folder.children.push({ type: 'folder', name: trimmed, children: [] });
        this._saveToolboxTree(tree);
        this.renderToolbox();
        this.showToast('Folder created', 'success');
    }

    deleteToolboxItem(name) {
        if (!confirm(`Are you sure you want to delete "${name}"? If it's a folder, all contents will be deleted.`)) return;
        const tree = this._ensureToolboxTree();
        const folder = this._findFolderByPath(tree, this._toolboxCurrentPath);
        if (!folder || !folder.children) return;
        folder.children = folder.children.filter(c => c.name !== name);
        this._saveToolboxTree(tree);
        this.renderToolbox();
        this.showToast(`Deleted: ${name}`, 'success');
    }

    // ==================== Agent Knowledge Base ====================

    _kbInitialized = false;
    _kbUploadQueue = [];

    _initKnowledgeBase() {
        if (this._kbInitialized) return;
        this._kbInitialized = true;

        const zone = document.getElementById('kbUploadZone');
        const input = document.getElementById('kbFileInput');
        if (!zone || !input) return;

        // Click to upload — stop propagation on input to avoid re-triggering
        zone.addEventListener('click', (e) => {
            if (e.target === input) return;
            input.click();
        });
        input.addEventListener('click', (e) => e.stopPropagation());

        // File input change
        input.addEventListener('change', (e) => {
            const files = Array.from(e.target.files);
            files.forEach(f => this.uploadKnowledgeFile(f));
            input.value = '';
        });

        // Drag & drop
        zone.addEventListener('dragover', (e) => {
            e.preventDefault();
            zone.classList.add('drag-over');
        });
        zone.addEventListener('dragleave', () => {
            zone.classList.remove('drag-over');
        });
        zone.addEventListener('drop', (e) => {
            e.preventDefault();
            zone.classList.remove('drag-over');
            const files = Array.from(e.dataTransfer.files).filter(f =>
                f.name.endsWith('.pdf') || f.name.endsWith('.txt')
            );
            if (files.length === 0) {
                this.showToast(t('kb.unsupported_format'), 'error');
                return;
            }
            files.forEach(f => this.uploadKnowledgeFile(f));
        });

        // Enter key for query
        const queryInput = document.getElementById('kbQueryInput');
        if (queryInput) {
            queryInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') this.queryKnowledgeBase();
            });
        }

        this.renderKnowledgeBase();
    }

    renderKnowledgeBase() {
        this._initKnowledgeBase();

        // Fetch status + indexing + files in parallel
        Promise.all([
            fetch('/api/knowledge/status').then(r => r.json()).catch(() => null),
            fetch('/api/knowledge/indexing').then(r => r.json()).catch(() => null),
            fetch('/api/knowledge/files').then(r => r.json()).catch(() => null),
        ]).then(([status, indexing, data]) => {
            // Status
            const statsEl = document.getElementById('kbStats');
            if (statsEl && status) {
                if (!status.initialized) {
                    statsEl.innerHTML = `<span class="kb-status-badge pending">${t('kb.initializing')}</span>`;
                } else {
                    statsEl.innerHTML = `
                        <span class="kb-status-badge ready">${t('kb.ready')}</span>
                        <span class="kb-stat">${t('kb.file_count')}: <b>${status.file_count}</b></span>
                        <span class="kb-stat">${t('kb.chunk_count')}: <b>${status.chunk_count}</b></span>
                    `;
                }
            }

            // Indexing tasks -> progress bars
            if (indexing && indexing.tasks) {
                indexing.tasks.forEach(task => {
                    if (task.status === 'done' || task.status === 'error') {
                        // Check if progress bar still exists
                        const existing = document.querySelector(`.kb-progress-item .kb-progress-filename`);
                        // Auto-refresh to pick up new chunk counts
                        if (task.status === 'done') {
                            setTimeout(() => this.renderKnowledgeBase(), 1000);
                        }
                    }
                });
            }

            // File list
            const listEl = document.getElementById('kbFileList');
            if (listEl && data) {
                const files = data.files || [];
                if (files.length === 0) {
                    listEl.innerHTML = `<div class="kb-empty">${t('kb.no_files')}</div>`;
                    return;
                }
                listEl.innerHTML = files.map(f => `
                    <div class="kb-file-item">
                        <span class="kb-file-icon ${f.ext === '.pdf' ? 'pdf' : 'txt'}">${f.ext === '.pdf' ? 'PDF' : 'TXT'}</span>
                        <span class="kb-file-name">${this.escapeHtml(f.name)}</span>
                        <span class="kb-file-size">${f.size_kb} KB</span>
                        <span class="kb-file-chunks">${f.chunks} ${t('kb.chunks')}</span>
                        <button class="kb-file-delete" onclick="manager.deleteKnowledgeFile('${this.escapeHtml(f.name)}')" title="${t('kb.delete_file')}">×</button>
                    </div>
                `).join('');
            }
        });

        // Poll indexing status every 3s
        this._pollIndexing();
    }

    _kbPollTimer = null;

    _pollIndexing() {
        if (this._kbPollTimer) clearInterval(this._kbPollTimer);
        this._kbPollTimer = setInterval(() => {
            if (this.currentView !== 'kb') { clearInterval(this._kbPollTimer); return; }
            fetch('/api/knowledge/indexing').then(r => r.json()).then(data => {
                const tasks = data.tasks || [];
                const active = tasks.filter(t => t.status === 'indexing' || t.status === 'reading');
                if (active.length === 0 && tasks.some(t => t.status === 'done' || t.status === 'error')) {
                    // Refresh file list and status
                    this.renderKnowledgeBase();
                }
                // Update progress bars for active tasks
                tasks.forEach(task => {
                    if (task.status === 'indexing' || task.status === 'reading') {
                        const el = document.querySelector(`.kb-progress-item .kb-progress-filename`);
                        // Find or create progress entry
                        let progEl = document.getElementById('kb-idx-' + task.filename);
                        if (!progEl) {
                            const container = document.getElementById('kbProgressArea');
                            if (!container) return;
                            progEl = document.createElement('div');
                            progEl.className = 'kb-progress-item';
                            progEl.id = 'kb-idx-' + task.filename;
                            progEl.innerHTML = `
                                <div class="kb-progress-info">
                                    <span class="kb-progress-filename">${this.escapeHtml(task.filename)}</span>
                                    <span class="kb-progress-label">${task.message}</span>
                                </div>
                                <div class="kb-progress-bar-track">
                                    <div class="kb-progress-bar-fill" style="width:${Math.max(0, task.progress)}%"></div>
                                </div>
                            `;
                            container.appendChild(progEl);
                        } else {
                            const fill = progEl.querySelector('.kb-progress-bar-fill');
                            const lbl = progEl.querySelector('.kb-progress-label');
                            if (fill) fill.style.width = Math.max(0, task.progress) + '%';
                            if (lbl) lbl.textContent = task.message;
                        }
                    } else if (task.status === 'done') {
                        const progEl = document.getElementById('kb-idx-' + task.filename);
                        if (progEl) {
                            const fill = progEl.querySelector('.kb-progress-bar-fill');
                            const lbl = progEl.querySelector('.kb-progress-label');
                            if (fill) { fill.style.width = '100%'; fill.classList.add('done'); }
                            if (lbl) { lbl.textContent = t('kb.done'); lbl.classList.add('done'); }
                            setTimeout(() => progEl.remove(), 2000);
                        }
                    } else if (task.status === 'error') {
                        const progEl = document.getElementById('kb-idx-' + task.filename);
                        if (progEl) {
                            const fill = progEl.querySelector('.kb-progress-bar-fill');
                            const lbl = progEl.querySelector('.kb-progress-label');
                            if (fill) { fill.style.width = '100%'; fill.classList.add('error'); }
                            if (lbl) { lbl.textContent = task.message; lbl.classList.add('error'); }
                            setTimeout(() => progEl.remove(), 4000);
                        }
                    }
                });
            }).catch(() => {});
        }, 3000);
    }

    exportKnowledgeBase() {
        window.open('/api/knowledge/export', '_blank');
    }

    uploadKnowledgeFile(file) {
        const formData = new FormData();
        formData.append('file', file);

        // Create progress entry
        const progressId = 'kb-progress-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
        this._showUploadProgress(progressId, file.name, 0, t('kb.uploading'));

        const xhr = new XMLHttpRequest();

        // Upload progress
        xhr.upload.addEventListener('progress', (e) => {
            if (e.lengthComputable) {
                const pct = Math.round((e.loaded / e.total) * 100);
                this._updateUploadProgress(progressId, pct, pct < 100 ? t('kb.uploading') : t('kb.indexing'));
            }
        });

        xhr.addEventListener('load', () => {
            try {
                const data = JSON.parse(xhr.responseText);
                if (data.success) {
                    // File uploaded, indexing happens in background
                    this._updateUploadProgress(progressId, 100, t('kb.indexing'));
                    // Don't remove progress bar yet — polling will update it
                    this.showToast(data.message, 'success');
                    this.renderKnowledgeBase();
                } else {
                    this._updateUploadProgress(progressId, -1, data.message || t('kb.upload_failed'));
                    setTimeout(() => this._removeUploadProgress(progressId), 3000);
                    this.showToast(data.message || t('kb.upload_failed'), 'error');
                }
            } catch (e) {
                this._updateUploadProgress(progressId, -1, t('kb.upload_failed'));
                setTimeout(() => this._removeUploadProgress(progressId), 3000);
            }
        });

        xhr.addEventListener('error', () => {
            this._updateUploadProgress(progressId, -1, t('kb.upload_failed'));
            setTimeout(() => this._removeUploadProgress(progressId), 3000);
            this.showToast(t('kb.upload_failed'), 'error');
        });

        xhr.open('POST', '/api/knowledge/upload');
        xhr.send(formData);
    }

    _showUploadProgress(id, filename, pct, label) {
        const container = document.getElementById('kbProgressArea');
        if (!container) return;
        const el = document.createElement('div');
        el.className = 'kb-progress-item';
        el.id = id;
        el.innerHTML = `
            <div class="kb-progress-info">
                <span class="kb-progress-filename">${this.escapeHtml(filename)}</span>
                <span class="kb-progress-label">${label}</span>
            </div>
            <div class="kb-progress-bar-track">
                <div class="kb-progress-bar-fill" style="width:${Math.max(0, pct)}%"></div>
            </div>
        `;
        container.appendChild(el);
    }

    _updateUploadProgress(id, pct, label) {
        const el = document.getElementById(id);
        if (!el) return;
        const fill = el.querySelector('.kb-progress-bar-fill');
        const lbl = el.querySelector('.kb-progress-label');
        if (fill) {
            if (pct < 0) {
                fill.style.width = '100%';
                fill.classList.add('error');
            } else {
                fill.style.width = pct + '%';
                if (pct >= 100) fill.classList.add('done');
            }
        }
        if (lbl) {
            lbl.textContent = label;
            if (pct < 0) lbl.classList.add('error');
            if (pct >= 100) lbl.classList.add('done');
        }
    }

    _removeUploadProgress(id) {
        const el = document.getElementById(id);
        if (el) el.remove();
    }

    deleteKnowledgeFile(filename) {
        if (!confirm(t('kb.confirm_delete') + ' "' + filename + '"?')) return;

        fetch(`/api/knowledge/file/${encodeURIComponent(filename)}`, {
            method: 'DELETE',
        })
        .then(r => r.json())
        .then(data => {
            if (data.success) {
                this.showToast(data.message, 'success');
                this.renderKnowledgeBase();
            } else {
                this.showToast(data.message, 'error');
            }
        })
        .catch(() => {
            this.showToast(t('kb.delete_failed'), 'error');
        });
    }

    queryKnowledgeBase() {
        const input = document.getElementById('kbQueryInput');
        const query = (input?.value || '').trim();
        if (!query) {
            this.showToast(t('kb.empty_query'), 'error');
            return;
        }

        const resultsEl = document.getElementById('kbResults');
        resultsEl.innerHTML = `<div class="kb-loading">${t('kb.searching')}...</div>`;

        fetch('/api/knowledge/query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query, top_k: 5 }),
        })
        .then(r => r.json())
        .then(data => {
            if (!data.success) {
                resultsEl.innerHTML = `<div class="kb-error">${this.escapeHtml(data.message)}</div>`;
                return;
            }
            const results = data.results || [];
            if (results.length === 0) {
                resultsEl.innerHTML = `<div class="kb-empty">${t('kb.no_results')}</div>`;
                return;
            }
            resultsEl.innerHTML = `
                <div class="kb-results-header">${t('kb.search_results')} (${results.length})</div>
                ${results.map((r, i) => `
                    <div class="kb-result-card">
                        <div class="kb-result-header">
                            <span class="kb-result-rank">#${i + 1}</span>
                            <span class="kb-result-source">${this.escapeHtml(r.source)}</span>
                            <span class="kb-result-similarity">${(r.similarity * 100).toFixed(1)}%</span>
                        </div>
                        <div class="kb-result-content">${this.escapeHtml(r.content)}</div>
                    </div>
                `).join('')}
            `;
        })
        .catch(() => {
            resultsEl.innerHTML = `<div class="kb-error">${t('kb.query_failed')}</div>`;
        });
    }

    // ==================== Settings ====================

    _getExportPathSetting() {
        try {
            return localStorage.getItem('xploreprint_export_path') || 'XplorePrint';
        } catch (e) {
            return 'XplorePrint';
        }
    }

    loadExportPathSetting() {
        const el = document.getElementById('exportPathSetting');
        if (el) {
            el.value = this._getExportPathSetting();
        }
    }

    saveExportPathSetting() {
        const el = document.getElementById('exportPathSetting');
        const value = (el?.value || '').trim();
        if (!value) {
            this.showToast('Path cannot be empty', 'error');
            return;
        }
        try {
            localStorage.setItem('xploreprint_export_path', value);
            this.showToast('Export path saved', 'success');
        } catch (e) {
            this.showToast('Save failed', 'error');
        }
    }

    async loadTeamInfo() {
        const el = document.getElementById('teamInfoMarkdown');
        if (!el) return;
        try {
            const res = await fetch('/api/team-info');
            const data = await res.json();
            if (data.success) {
                el.innerHTML = data.html;
            } else {
                el.innerHTML = '<p class="text-muted">Team info load failed</p>';
            }
        } catch (e) {
            el.innerHTML = '<p class="text-muted">Team info load failed</p>';
        }
    }

    // ==================== G3D - Git for 3D Prints ====================

    _g3dProjectId = null;

    async loadG3DProjects() {
        const list = document.getElementById('g3dProjectList');
        list.innerHTML = `<div class="empty-state"><div class="loading-spinner"><div class="spinner-dot"></div><div class="spinner-dot"></div><div class="spinner-dot"></div></div><p>${t('misc.loading')}</p></div>`;
        try {
            const res = await fetch('/api/g3d/projects');
            const projects = await res.json();
            if (!projects.length) {
                list.innerHTML = `<div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z"/></svg><p>${t('g3d.no_projects')}</p><span>${t('g3d.no_projects_hint')}</span><button class="btn btn-primary empty-state-action" onclick="manager.showG3DCreateProject()">${t('g3d.new_project')}</button></div>`;
                return;
            }
            list.innerHTML = projects.map(p => `
                <div class="g3d-project-card" onclick="manager.g3dOpenProject('${p.id}')">
                    <div class="g3d-project-icon">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:20px;height:20px;"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
                    </div>
                    <div class="g3d-project-info">
                        <div class="g3d-project-name">${this._escapeHtml(p.name)}<span class="g3d-visibility-badge">${p.visibility === 'private' ? 'Private' : 'Public'}</span>${p.forked_from ? '<span class="g3d-fork-badge" title="Forked">Fork</span>' : ''}</div>
                        <div class="g3d-project-desc">${this._escapeHtml(p.description || 'No description')}</div>
                        ${(p.tags && p.tags.length) ? `<div class="g3d-project-tags">${p.tags.map(t => `<span class="g3d-project-tag">${this._escapeHtml(t)}</span>`).join('')}</div>` : ''}
                    </div>
                    <div class="g3d-project-meta">
                        <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>${p.file_count || 0}</span>
                        <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>${p.commit_count || 0}</span>
                    </div>
                    <div class="g3d-project-date">${this._formatDate(p.updated_at)}</div>
                    <div class="g3d-project-fork-btn" onclick="event.stopPropagation();manager._g3dForkProject('${p.id}')" title="Fork this project">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 01-9 9"/></svg>
                    </div>
                </div>
            `).join('');
        } catch (e) {
            list.innerHTML = '<div class="empty-state"><p>Load failed</p><span>Please check server connection</span></div>';
        }
    }

    async g3dOpenProject(projectId) {
        this._g3dProjectId = projectId;
        document.getElementById('g3dContent').style.display = 'none';
        document.getElementById('g3dDetail').style.display = 'block';
        try {
            const res = await fetch(`/api/g3d/projects/${projectId}`);
            const project = await res.json();
            document.getElementById('g3dDetailName').textContent = project.name;
            const descEl = document.getElementById('g3dDetailDesc');
            let descHtml = this._escapeHtml(project.description || '');
            if (project.forked_from) {
                descHtml += descHtml ? '<br>' : '';
                descHtml += '<span class="g3d-forked-from">Forked from <a href="#" onclick="manager.g3dOpenProject(\'' + project.forked_from + '\');return false;">' + project.forked_from + '</a></span>';
            }
            descEl.innerHTML = descHtml;
            const badge = document.getElementById('g3dVisibilityBadge');
            badge.textContent = project.visibility === 'private' ? 'Private' : 'Public';
            badge.className = 'g3d-visibility-badge' + (project.visibility === 'private' ? ' private' : '');
            document.getElementById('g3dStatFiles').textContent = project.file_count || 0;
            document.getElementById('g3dStatCommits').textContent = project.commit_count || 0;
            document.getElementById('g3dStatBranch').textContent = project.default_branch || 'main';
            const updatedSpan = document.querySelector('#g3dStatUpdated span');
            if (updatedSpan) updatedSpan.textContent = this._formatDate(project.updated_at);
            this._renderG3DTags(project.tags || []);
            this._renderG3DFiles(project.files || []);
            this._renderG3DCommits(project.commits || []);
            this._renderG3DStaging();
            this._renderG3DReadme(project.readme || '');
            this._renderG3DAssembly(project.assemblies || []);

            const mergeBtn = document.getElementById('g3dMergeBtn');
            if (mergeBtn) {
                try {
                    const allRes = await fetch('/api/g3d/projects');
                    const allProjects = await allRes.json();
                    const hasFork = Array.isArray(allProjects) && allProjects.some(p => p.forked_from === projectId);
                    mergeBtn.style.display = hasFork ? 'inline-flex' : 'none';
                } catch (e) {
                    mergeBtn.style.display = 'none';
                }
            }
        } catch (e) {
            this.showToast('Load project failed', 'error');
        }
    }

    g3dBackToList() {
        this._g3dProjectId = null;
        document.getElementById('g3dContent').style.display = 'block';
        document.getElementById('g3dDetail').style.display = 'none';
        this.loadG3DProjects();
    }

    showG3DCreateProject() {
        this._showG3DModal(t('g3d.create_project'), '', '', (name, desc) => {
            this._g3dCreateProject(name, desc);
        });
    }

    async _g3dCreateProject(name, description) {
        try {
            const res = await fetch('/api/g3d/projects', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, description }),
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Project created successfully', 'success');
                this.loadG3DProjects();
            } else {
                this.showToast(data.message || 'Create failed', 'error');
            }
        } catch (e) {
            this.showToast('Create failed', 'error');
        }
    }

    async g3dDeleteCurrentProject() {
        if (!this._g3dProjectId) return;
        const key = prompt('⚠️ Deleting project requires admin key, please enter key:');
        if (!key) return;
        if (!confirm(t('confirm.delete_project'))) return;
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ admin_key: key })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Project deleted', 'success');
                this.g3dBackToList();
            } else {
                this.showToast(data.message || t('toast.delete_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    async _g3dEditProject() {
        const name = document.getElementById('g3dDetailName').textContent;
        const desc = document.getElementById('g3dDetailDesc').textContent;
        this._showG3DModal(t('g3d.edit_project'), name, desc, (newName, newDesc) => {
            fetch(`/api/g3d/projects/${this._g3dProjectId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newName, description: newDesc })
            }).then(r => r.json()).then(data => {
                if (data.success) {
                    this.showToast(t('toast.updated'), 'success');
                    this.g3dOpenProject(this._g3dProjectId);
                } else {
                    this.showToast(data.message || t('toast.update_failed'), 'error');
                }
            }).catch(() => this.showToast(t('toast.update_failed'), 'error'));
        });
    }

    _showG3DModal(title, nameVal, descVal, onSubmit) {
        const overlay = document.createElement('div');
        overlay.className = 'g3d-modal-overlay';
        overlay.innerHTML = `
            <div class="g3d-modal">
                <h3>${this._escapeHtml(title)}</h3>
                <label>${t('g3d.project_name')}</label>
                <input type="text" id="g3dModalName" value="${this._escapeHtml(nameVal)}" />
                <label>${t('g3d.project_desc')}</label>
                <textarea id="g3dModalDesc">${this._escapeHtml(descVal)}</textarea>
                <div class="g3d-modal-actions">
                    <button class="btn btn-outline" id="g3dModalCancel">${t('g3d.cancel')}</button>
                    <button class="btn btn-primary" id="g3dModalSubmit">${t('g3d.save')}</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        const nameInput = overlay.querySelector('#g3dModalName');
        nameInput.focus();
        nameInput.select();
        overlay.querySelector('#g3dModalCancel').onclick = () => overlay.remove();
        overlay.querySelector('#g3dModalSubmit').onclick = () => {
            const n = nameInput.value.trim();
            if (!n) { nameInput.focus(); return; }
            const d = overlay.querySelector('#g3dModalDesc').value.trim();
            overlay.remove();
            onSubmit(n, d);
        };
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
        overlay.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target === nameInput) {
                overlay.querySelector('#g3dModalSubmit').click();
            }
        });
    }

    _g3dViewMode = 'list';
    toggleG3DView(mode) {
        this._g3dViewMode = mode;
        const list = document.getElementById('g3dProjectList');
        list.className = mode === 'grid' ? 'g3d-project-grid' : 'g3d-project-list';
        document.querySelectorAll('.g3d-view-toggle button').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mode === mode);
        });
    }

    g3dTriggerUpload() {
        document.getElementById('g3dFileInput').click();
    }

    async g3dHandleFileUpload(event) {
        const files = event.target.files;
        if (!files.length) return;
        for (const file of files) {
            const formData = new FormData();
            formData.append('file', file);
            try {
                const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/upload`, {
                    method: 'POST',
                    body: formData,
                });
                const data = await res.json();
                if (!data.success) {
                    this.showToast(t('toast.upload_failed'), 'error');
                }
            } catch (e) {
                this.showToast(t('toast.upload_failed'), 'error');
            }
        }
        event.target.value = '';
        this._renderG3DStaging();
    }

    async _renderG3DStaging() {
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/staging`);
            const files = await res.json();
            const container = document.getElementById('g3dStagingFiles');
            const actions = document.getElementById('g3dStagingActions');
            if (!files.length) {
                container.innerHTML = '';
                actions.style.display = 'none';
                return;
            }
            actions.style.display = 'flex';
            container.innerHTML = files.map(f => `
                <div class="g3d-staging-file">
                    <span class="file-name">${this._escapeHtml(f.name)}</span>
                    <span class="file-size">${this._formatFileSize(f.size)}</span>
                    <span class="file-remove" onclick="event.stopPropagation();manager._g3dRemoveStagingFile('${f.name}')">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </span>
                </div>
            `).join('');
        } catch (e) {
            /* ignore */
        }
    }

    async _g3dRemoveStagingFile(filename) {
        try {
            await fetch(`/api/g3d/projects/${this._g3dProjectId}/staging/${encodeURIComponent(filename)}`, { method: 'DELETE' });
            this._renderG3DStaging();
        } catch (e) {
            /* ignore */
        }
    }

    async g3dClearStaging() {
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/staging`, { method: 'DELETE' });
            const data = await res.json();
            if (data.success) {
                this.showToast(`Cleared ${data.cleared} staging files`, 'info');
                this._renderG3DStaging();
            }
        } catch (e) {
            this.showToast(t('toast.clear_failed'), 'error');
        }
    }

    async g3dCommit() {
        const message = document.getElementById('g3dCommitMessage').value.trim();
        if (!message) {
            this.showToast('Please enter commit message', 'warning');
            return;
        }
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/commits`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message }),
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Commit successful', 'success');
                document.getElementById('g3dCommitMessage').value = '';
                this._renderG3DStaging();
                this.g3dOpenProject(this._g3dProjectId);
            } else {
                this.showToast(data.message || 'Commit failed', 'error');
            }
        } catch (e) {
            this.showToast('Commit failed', 'error');
        }
    }

    _renderG3DFiles(files) {
        const list = document.getElementById('g3dFileList');
        if (!files.length) {
            list.innerHTML = `<div class="empty-state" style="padding:20px;"><span style="font-size:12px;">${t('g3d.no_files')}</span></div>`;
            return;
        }
        list.innerHTML = files.map(f => {
            const ext = (f.ext || '').replace('.', '');
            return `
                <div class="g3d-file-item">
                    <div class="g3d-file-icon ${ext}">${ext.toUpperCase().substring(0, 3)}</div>
                    <div class="g3d-file-info">
                        <div class="g3d-file-name">${this._escapeHtml(f.name)}</div>
                        <div class="g3d-file-meta">${this._formatFileSize(f.size)}</div>
                    </div>
                    <div class="g3d-file-actions">
                        <a class="g3d-file-download" href="/api/g3d/projects/${this._g3dProjectId}/download/${encodeURIComponent(f.name)}" title="Download">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        </a>
                        <button class="g3d-file-delete" onclick="event.preventDefault();manager._g3dDeleteFile('${this._escapeHtml(f.name).replace(/'/g, "\\'")}')" title="Delete file">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                        </button>
                    </div>
                </div>
            `;
        }).join('');
    }

    _renderG3DCommits(commits) {
        const list = document.getElementById('g3dCommitList');
        const countEl = document.getElementById('g3dCommitCount');
        const titleEl = list?.previousElementSibling;
        if (countEl) countEl.textContent = commits.length;
        if (!commits.length) {
            list.innerHTML = `<div class="empty-state" style="padding:20px;"><span style="font-size:12px;">${t('g3d.no_commits')}</span></div>`;
            if (titleEl) titleEl.classList.remove('collapsed');
            list.style.maxHeight = '';
            list.classList.remove('collapsed');
            return;
        }
        list.innerHTML = `<div class="g3d-commit-timeline">${commits.map(c => `
            <div class="g3d-commit-item">
                <div class="g3d-commit-body">
                    <div class="g3d-commit-message">${this._escapeHtml(c.message)}</div>
                    <div class="g3d-commit-meta">
                        <span class="g3d-commit-id" title="${c.id}">${c.id}</span>
                        <span>${this._formatDate(c.timestamp)}</span>
                        <span>${c.file_count || 0} ${t('g3d.files')}</span>
                    </div>
                    ${c.files && c.files.length ? `
                    <div class="g3d-commit-files">
                        ${c.files.map(fn => `<span class="g3d-commit-file-tag" onclick="event.stopPropagation();window.open('/api/g3d/projects/${this._g3dProjectId}/download/${encodeURIComponent(fn)}?commit_id=${c.id}')">${this._escapeHtml(fn)}</span>`).join('')}
                    </div>
                    ` : ''}
                    <div class="g3d-commit-actions">
                        <button class="btn btn-outline btn-sm" onclick="event.stopPropagation();manager._g3dDeleteCommit('${c.id}')">${t('dashboard.delete')}</button>
                    </div>
                </div>
            </div>
        `).join('')}</div>`;
        // Restore collapsed state if title was collapsed
        if (titleEl && titleEl.classList.contains('collapsed')) {
            list.classList.add('collapsed');
        } else {
            list.style.maxHeight = list.scrollHeight + 'px';
        }
    }

    toggleG3DCommits() {
        const titleEl = document.querySelector('.g3d-section-collapsible');
        const list = document.getElementById('g3dCommitList');
        if (!titleEl || !list) return;
        const isCollapsed = titleEl.classList.toggle('collapsed');
        if (isCollapsed) {
            list.classList.add('collapsed');
        } else {
            list.classList.remove('collapsed');
            list.style.maxHeight = list.scrollHeight + 'px';
        }
    }

    async _g3dDeleteCommit(commitId) {
        const key = prompt('⚠️ Deleting commit requires admin key, please enter key:');
        if (!key) return;
        if (!confirm(t('confirm.delete_commit'))) return;
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/commits/${commitId}`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ admin_key: key })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Commit deleted', 'success');
                this.g3dOpenProject(this._g3dProjectId);
            } else {
                this.showToast(data.message || t('toast.delete_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    async _g3dDeleteFile(filename) {
        const key = prompt('⚠️ Deleting file requires admin key, please enter key:');
        if (!key) return;
        if (!confirm(`Are you sure you want to delete file "${filename}"? This cannot be undone.`)) return;
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/files/${encodeURIComponent(filename)}`, {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ admin_key: key })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('File deleted', 'success');
                this.g3dOpenProject(this._g3dProjectId);
            } else {
                this.showToast(data.message || t('toast.delete_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    _g3dFilterProjects(query) {
        clearTimeout(this._g3dSearchTimer);
        this._g3dSearchTimer = setTimeout(() => {
            const q = (query || '').toLowerCase();
            document.querySelectorAll('.g3d-project-card').forEach(card => {
                const name = (card.querySelector('.g3d-project-name')?.textContent || '').toLowerCase();
                const desc = (card.querySelector('.g3d-project-desc')?.textContent || '').toLowerCase();
                card.style.display = (!q || name.includes(q) || desc.includes(q)) ? '' : 'none';
            });
        }, 300);
    }

    _renderG3DTags(tags) {
        const row = document.getElementById('g3dTagsRow');
        if (!row) return;
        let html = (tags || []).map(t => `
            <span class="g3d-tag">${this._escapeHtml(t)}<span class="g3d-tag-remove" onclick="manager._g3dRemoveTag('${this._escapeHtml(t).replace(/'/g, "\\'")}')">&times;</span></span>
        `).join('');
        html += '<span class="g3d-tag-add" onclick="manager._g3dAddTag()">+ Add Tag</span>';
        row.innerHTML = html;
    }

    async _g3dRemoveTag(tag) {
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}`);
            const project = await res.json();
            const tags = (project.tags || []).filter(t => t !== tag);
            await fetch(`/api/g3d/projects/${this._g3dProjectId}/tags`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tags })
            });
            this._renderG3DTags(tags);
        } catch (e) {
            /* ignore */
        }
    }

    async _g3dAddTag() {
        const tag = prompt('Enter new tag:');
        if (!tag || !tag.trim()) return;
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}`);
            const project = await res.json();
            const tags = [...(project.tags || []), tag.trim()];
            await fetch(`/api/g3d/projects/${this._g3dProjectId}/tags`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tags })
            });
            this._renderG3DTags(tags);
        } catch (e) {
            /* ignore */
        }
    }

    _renderG3DReadme(readme) {
        const area = document.getElementById('g3dReadmeArea');
        if (!area) return;
        if (readme) {
            area.innerHTML = `
                <div class="g3d-readme-content" id="g3dReadmeContent">${this._parseMarkdown(readme)}</div>
                <div style="margin-top:8px;" id="g3dReadmeEditBtn">
                    <button class="btn btn-outline btn-sm" onclick="manager._g3dEditReadme()">Edit README</button>
                </div>
                <div class="g3d-readme-edit" style="display:none;" id="g3dReadmeEdit">
                    <textarea class="form-control" id="g3dReadmeTextarea" rows="10" style="width:100%;">${this._escapeHtml(readme)}</textarea>
                    <div style="margin-top:8px;display:flex;gap:6px;">
                        <button class="btn btn-primary btn-sm" onclick="manager._g3dSaveReadme()">Save</button>
                        <button class="btn btn-outline btn-sm" onclick="manager._g3dCancelReadme()">Cancel</button>
                    </div>
                </div>
            `;
        } else {
            area.innerHTML = `
                <div class="g3d-readme-empty">
                    <p>No README yet</p>
                    <p style="font-size:11px;">Add README to describe your project</p>
                    <button class="btn btn-outline btn-sm" onclick="manager._g3dEditReadme()">Add README</button>
                </div>
                <div class="g3d-readme-edit" style="display:none;" id="g3dReadmeEdit">
                    <textarea class="form-control" id="g3dReadmeTextarea" rows="10" style="width:100%;" placeholder="Write project description in Markdown..."></textarea>
                    <div style="margin-top:8px;display:flex;gap:6px;">
                        <button class="btn btn-primary btn-sm" onclick="manager._g3dSaveReadme()">Save</button>
                        <button class="btn btn-outline btn-sm" onclick="manager._g3dCancelReadme()">Cancel</button>
                    </div>
                </div>
            `;
        }
    }

    _g3dEditReadme() {
        const content = document.getElementById('g3dReadmeContent');
        const edit = document.getElementById('g3dReadmeEdit');
        const empty = document.querySelector('.g3d-readme-empty');
        const editBtn = document.getElementById('g3dReadmeEditBtn');
        if (content) content.style.display = 'none';
        if (empty) empty.style.display = 'none';
        if (editBtn) editBtn.style.display = 'none';
        if (edit) edit.style.display = 'block';
    }

    _g3dCancelReadme() {
        const content = document.getElementById('g3dReadmeContent');
        const edit = document.getElementById('g3dReadmeEdit');
        const empty = document.querySelector('.g3d-readme-empty');
        const editBtn = document.getElementById('g3dReadmeEditBtn');
        if (edit) edit.style.display = 'none';
        if (content) content.style.display = 'block';
        if (empty) empty.style.display = '';
        if (editBtn) editBtn.style.display = '';
    }

    async _g3dSaveReadme() {
        const textarea = document.getElementById('g3dReadmeTextarea');
        if (!textarea) return;
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/readme`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ readme: textarea.value })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('README saved', 'success');
                this._renderG3DReadme(textarea.value);
            } else {
                this.showToast(data.message || 'Save failed', 'error');
            }
        } catch (e) {
            this.showToast('Save failed', 'error');
        }
    }

    _renderG3DAssembly(assemblies) {
        const area = document.getElementById('g3dAssemblyArea');
        if (!area) return;
        const list = assemblies || [];
        const cards = list.map((a, i) => {
            const parts = a.parts || [];
            const partCount = a.part_count || parts.length;
            return `
                <div class="g3d-assembly-card" data-assembly-id="${this._escapeHtml(a.id)}">
                    <div class="g3d-assembly-card-header">
                        <h4>${this._escapeHtml(a.assembly_name)}</h4>
                        <div class="g3d-assembly-card-actions">
                            <button class="btn btn-outline btn-sm" onclick="manager._g3dEditAssembly('${this._escapeHtml(a.id)}')">Edit</button>
                            <button class="btn btn-outline btn-sm btn-danger" onclick="manager._g3dDeleteAssembly('${this._escapeHtml(a.id)}')">Delete</button>
                        </div>
                    </div>
                    <div class="assembly-meta">
                        <span>Part count: ${partCount}</span>
                        ${a.updated_at ? `<span>Updated: ${this._formatDate(a.updated_at)}</span>` : ''}
                    </div>
                    ${parts.length ? `<div class="assembly-parts">${parts.map(p => `<span class="assembly-part-tag">${this._escapeHtml(p)}</span>`).join('')}</div>` : ''}
                    ${a.notes ? `<div class="assembly-notes">${this._escapeHtml(a.notes)}</div>` : ''}
                    <div class="g3d-assembly-edit" style="display:none;" id="g3dAssemblyEdit_${this._escapeHtml(a.id)}">
                        <div class="form-group">
                            <label>Assembly Name</label>
                            <input type="text" class="form-control" id="g3dAssemblyName_${this._escapeHtml(a.id)}" value="${this._escapeHtml(a.assembly_name)}">
                        </div>
                        <div class="form-group">
                            <label>Part List (one per line)</label>
                            <textarea class="form-control" id="g3dAssemblyParts_${this._escapeHtml(a.id)}" rows="4">${parts.join('\n')}</textarea>
                        </div>
                        <div class="form-group">
                            <label>Notes</label>
                            <textarea class="form-control" id="g3dAssemblyNotes_${this._escapeHtml(a.id)}" rows="3">${this._escapeHtml(a.notes || '')}</textarea>
                        </div>
                        <div style="display:flex;gap:6px;">
                            <button class="btn btn-primary btn-sm" onclick="manager._g3dSaveAssembly('${this._escapeHtml(a.id)}')">Save</button>
                            <button class="btn btn-outline btn-sm" onclick="manager._g3dCancelAssembly('${this._escapeHtml(a.id)}')">Cancel</button>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        area.innerHTML = `
            <div class="g3d-assembly-list" id="g3dAssemblyList">
                ${cards || '<div class="g3d-assembly-empty"><p>No assembly info</p><p style="font-size:11px;">Add assembly to document part composition</p></div>'}
            </div>
            <div style="margin-top:12px;display:flex;gap:6px;">
                <button class="btn btn-outline btn-sm" onclick="manager._g3dAddAssembly()">+ Add Assembly</button>
            </div>
            <div class="g3d-assembly-edit" style="display:none;" id="g3dAssemblyAddEdit">
                <div class="form-group">
                    <label>Assembly Name</label>
                    <input type="text" class="form-control" id="g3dAssemblyAddName" placeholder="e.g.: Robot chassis assembly">
                </div>
                <div class="form-group">
                    <label>Part List (one per line)</label>
                    <textarea class="form-control" id="g3dAssemblyAddParts" rows="4" placeholder="chassis_base.sldprt&#10;motor_bracket.sldprt"></textarea>
                </div>
                <div class="form-group">
                    <label>Notes</label>
                    <textarea class="form-control" id="g3dAssemblyAddNotes" rows="3"></textarea>
                </div>
                <div style="display:flex;gap:6px;">
                    <button class="btn btn-primary btn-sm" onclick="manager._g3dSaveNewAssembly()">Add</button>
                    <button class="btn btn-outline btn-sm" onclick="manager._g3dCancelAddAssembly()">Cancel</button>
                </div>
            </div>
        `;
    }

    _g3dAddAssembly() {
        const edit = document.getElementById('g3dAssemblyAddEdit');
        if (edit) edit.style.display = 'block';
    }

    _g3dCancelAddAssembly() {
        const edit = document.getElementById('g3dAssemblyAddEdit');
        if (edit) edit.style.display = 'none';
        const name = document.getElementById('g3dAssemblyAddName');
        const parts = document.getElementById('g3dAssemblyAddParts');
        const notes = document.getElementById('g3dAssemblyAddNotes');
        if (name) name.value = '';
        if (parts) parts.value = '';
        if (notes) notes.value = '';
    }

    async _g3dSaveNewAssembly() {
        const name = document.getElementById('g3dAssemblyAddName').value.trim();
        const partsText = document.getElementById('g3dAssemblyAddParts').value.trim();
        const notes = document.getElementById('g3dAssemblyAddNotes').value.trim();
        if (!name) { this.showToast('Please enter assembly name', 'error'); return; }
        const parts = partsText ? partsText.split('\n').map(s => s.trim()).filter(Boolean) : [];
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/assembly`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ assembly_name: name, parts, notes, part_count: parts.length })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Assembly added', 'success');
                this._renderG3DAssembly(data.assemblies);
            } else {
                this.showToast(data.message || 'Add failed', 'error');
            }
        } catch (e) {
            this.showToast('Add failed', 'error');
        }
    }

    _g3dEditAssembly(assemblyId) {
        const card = document.querySelector(`.g3d-assembly-card[data-assembly-id="${assemblyId}"]`);
        if (!card) return;
        const info = card.querySelector('.g3d-assembly-card-header');
        const meta = card.querySelector('.assembly-meta');
        const parts = card.querySelector('.assembly-parts');
        const notes = card.querySelector('.assembly-notes');
        const edit = document.getElementById(`g3dAssemblyEdit_${assemblyId}`);
        if (info) info.style.display = 'none';
        if (meta) meta.style.display = 'none';
        if (parts) parts.style.display = 'none';
        if (notes) notes.style.display = 'none';
        if (edit) edit.style.display = 'block';
    }

    _g3dCancelAssembly(assemblyId) {
        const card = document.querySelector(`.g3d-assembly-card[data-assembly-id="${assemblyId}"]`);
        if (!card) return;
        const info = card.querySelector('.g3d-assembly-card-header');
        const meta = card.querySelector('.assembly-meta');
        const parts = card.querySelector('.assembly-parts');
        const notes = card.querySelector('.assembly-notes');
        const edit = document.getElementById(`g3dAssemblyEdit_${assemblyId}`);
        if (info) info.style.display = '';
        if (meta) meta.style.display = '';
        if (parts) parts.style.display = '';
        if (notes) notes.style.display = '';
        if (edit) edit.style.display = 'none';
    }

    async _g3dSaveAssembly(assemblyId) {
        const name = document.getElementById(`g3dAssemblyName_${assemblyId}`).value.trim();
        const partsText = document.getElementById(`g3dAssemblyParts_${assemblyId}`).value.trim();
        const notes = document.getElementById(`g3dAssemblyNotes_${assemblyId}`).value.trim();
        const parts = partsText ? partsText.split('\n').map(s => s.trim()).filter(Boolean) : [];
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/assembly/${assemblyId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ assembly_name: name, parts, notes, part_count: parts.length })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Assembly updated', 'success');
                this._renderG3DAssembly(data.assemblies);
            } else {
                this.showToast(data.message || 'Save failed', 'error');
            }
        } catch (e) {
            this.showToast('Save failed', 'error');
        }
    }

    async _g3dDeleteAssembly(assemblyId) {
        if (!confirm(t('confirm.delete_assembly'))) return;
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/assembly/${assemblyId}`, {
                method: 'DELETE'
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Assembly deleted', 'success');
                this._renderG3DAssembly(data.assemblies);
            } else {
                this.showToast(data.message || t('toast.delete_failed'), 'error');
            }
        } catch (e) {
            this.showToast(t('toast.delete_failed'), 'error');
        }
    }

    async _g3dForkProject(projectId) {
        const name = prompt('Please enter Fork project name:');
        if (!name || !name.trim()) return;
        try {
            const res = await fetch(`/api/g3d/projects/${projectId}/fork`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name.trim() })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Fork successful', 'success');
                this.loadG3DProjects();
            } else {
                this.showToast(data.message || 'Fork failed', 'error');
            }
        } catch (e) {
            this.showToast('Fork failed', 'error');
        }
    }

    async _g3dForkCurrentProject() {
        if (!this._g3dProjectId) return;
        const name = prompt('Please enter Fork project name:');
        if (!name || !name.trim()) return;
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/fork`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name.trim() })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Fork successful', 'success');
            } else {
                this.showToast(data.message || 'Fork failed', 'error');
            }
        } catch (e) {
            this.showToast('Fork failed', 'error');
        }
    }

    async _g3dShowMergeDialog() {
        const mergeBtn = document.getElementById('g3dMergeBtn');
        const overlay = document.getElementById('g3dMergeOverlay');
        const sourceSelect = document.getElementById('g3dMergeSource');
        const diffDiv = document.getElementById('g3dMergeDiff');
        const msgGroup = document.getElementById('g3dMergeMsgGroup');
        const executeBtn = document.getElementById('g3dMergeExecuteBtn');

        sourceSelect.innerHTML = '<option value="">-- Select Fork project --</option>';
        diffDiv.innerHTML = '';
        msgGroup.style.display = 'none';
        executeBtn.style.display = 'none';
        document.getElementById('g3dMergeMessage').value = '';

        try {
            const res = await fetch('/api/g3d/projects');
            const projects = await res.json();
            let hasFork = false;
            projects.forEach(p => {
                if (p.forked_from === this._g3dProjectId) {
                    hasFork = true;
                    const opt = document.createElement('option');
                    opt.value = p.id;
                    opt.textContent = p.name;
                    sourceSelect.appendChild(opt);
                }
            });
            if (!hasFork) {
                this.showToast('Current project has no Fork sub-projects', 'warning');
                return;
            }
        } catch (e) {
            this.showToast(t('toast.get_projects_failed'), 'error');
            return;
        }

        overlay.style.display = 'flex';

        sourceSelect.onchange = async () => {
            const sourceId = sourceSelect.value;
            if (!sourceId) {
                diffDiv.innerHTML = '';
                msgGroup.style.display = 'none';
                executeBtn.style.display = 'none';
                return;
            }
            try {
                const diffRes = await fetch(`/api/g3d/projects/${sourceId}/diff/${this._g3dProjectId}`);
                const diff = await diffRes.json();
                let html = '<div class="g3d-diff-summary">';
                if (diff.total_changes === 0) {
                    html += '<div class="g3d-diff-empty">Two project files are identical, no changes to merge</div>';
                    msgGroup.style.display = 'none';
                    executeBtn.style.display = 'none';
                } else {
                    html += `<div class="g3d-diff-stat">Found <strong>${diff.total_changes}</strong> changes</div>`;
                    if (diff.added.length) {
                        html += `<div class="g3d-diff-section"><div class="g3d-diff-label g3d-diff-added">+ ${diff.added.length} added files</div>`;
                        diff.added.forEach(f => { html += `<div class="g3d-diff-file g3d-diff-file-added">+ ${this._escapeHtml(f.name)} (${f.size_kb} KB)</div>`; });
                        html += '</div>';
                    }
                    if (diff.modified.length) {
                        html += `<div class="g3d-diff-section"><div class="g3d-diff-label g3d-diff-modified">~ ${diff.modified.length} modified files</div>`;
                        diff.modified.forEach(f => { html += `<div class="g3d-diff-file g3d-diff-file-modified">~ ${this._escapeHtml(f.name)} (${f.source_size_kb}KB → ${f.target_size_kb}KB)</div>`; });
                        html += '</div>';
                    }
                    if (diff.deleted.length) {
                        html += `<div class="g3d-diff-section"><div class="g3d-diff-label g3d-diff-deleted">- ${diff.deleted.length} deleted files</div>`;
                        diff.deleted.forEach(f => { html += `<div class="g3d-diff-file g3d-diff-file-deleted">- ${this._escapeHtml(f.name)} (${f.size_kb} KB)</div>`; });
                        html += '</div>';
                    }
                    msgGroup.style.display = 'block';
                    executeBtn.style.display = 'inline-flex';
                }
                html += '</div>';
                diffDiv.innerHTML = html;
            } catch (e) {
                diffDiv.innerHTML = '<div class="g3d-diff-empty">Failed to get differences</div>';
            }
        };
    }

    _g3dCloseMergeDialog() {
        document.getElementById('g3dMergeOverlay').style.display = 'none';
    }

    async _g3dDoMerge() {
        const sourceId = document.getElementById('g3dMergeSource').value;
        const message = document.getElementById('g3dMergeMessage').value.trim();
        if (!sourceId) { this.showToast('Please select source project', 'error'); return; }
        if (!message) { this.showToast('Please enter merge message', 'error'); return; }
        try {
            const res = await fetch(`/api/g3d/projects/${this._g3dProjectId}/merge`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ source_id: sourceId, message })
            });
            const data = await res.json();
            if (data.success) {
                this.showToast('Merge successful', 'success');
                this._g3dCloseMergeDialog();
                this.g3dOpenProject(this._g3dProjectId);
            } else {
                this.showToast(data.message || 'Merge failed', 'error');
            }
        } catch (e) {
            this.showToast('Merge failed', 'error');
        }
    }

    _parseMarkdown(text) {
        if (!text) return '';
        let html = this._escapeHtml(text);
        html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
        html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
        html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');
        html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
        html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
        html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
        html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
        html = html.replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>');
        html = html.replace(/^---$/gm, '<hr>');
        html = html.replace(/\n/g, '<br>');
        return html;
    }

    _formatDate(iso) {
        if (!iso) return '';
        try {
            const d = new Date(iso);
            const now = new Date();
            const diff = now - d;
            if (diff < 60000) return t('time.just_now');
            if (diff < 3600000) return t('time.min_ago', Math.floor(diff / 60000));
            if (diff < 86400000) return t('time.hours_ago', Math.floor(diff / 3600000));
            if (diff < 604800000) return t('time.days_ago', Math.floor(diff / 86400000));
            return d.toLocaleDateString('en-US');
        } catch (e) {
            return iso;
        }
    }

    // ==================== HMS Library ====================

    loadHmsLibrary() {
        this._hmsAllData = [];
        this._hmsLoading = false;
        fetch('/api/hms-library')
            .then(r => r.json())
            .then(data => {
                if (data.success) {
                    this._hmsAllData = data.codes;
                    this.renderHmsTable(data.codes);
                }
            })
            .catch(() => {
                document.getElementById('hmsTableBody').innerHTML =
                    '<tr><td colspan="4" style="text-align:center;padding:40px;color:var(--danger);">Load failed, please check server</td></tr>';
            });
    }

    onHmsSearch() {
        const term = document.getElementById('hmsSearch').value.trim().toLowerCase();
        if (!term) {
            this.renderHmsTable(this._hmsAllData);
            return;
        }
        const scored = [];
        for (const entry of this._hmsAllData) {
            const texts = [
                entry.hms_code.toLowerCase(),
                entry.description.toLowerCase(),
                (entry.printers || []).join(' ').toLowerCase(),
            ];
            const best = Math.max(...texts.map(t => this._fuzzyScore(t, term)));
            if (best > 0) {
                scored.push({ entry, score: best });
            }
        }
        scored.sort((a, b) => b.score - a.score);
        this.renderHmsTable(scored.map(s => s.entry));
    }

    _fuzzyScore(text, term) {
        if (text.includes(term)) return 100;
        let score = 0;
        let ti = 0;
        let consecutive = 0;
        let lastMatch = -2;
        for (let i = 0; i < text.length && ti < term.length; i++) {
            if (text[i] === term[ti]) {
                score += 10;
                if (i === lastMatch + 1) {
                    consecutive++;
                    score += consecutive * 2;
                } else {
                    consecutive = 0;
                }
                lastMatch = i;
                ti++;
            }
        }
        if (ti < term.length) return 0;
        return score;
    }

    renderHmsTable(codes) {
        const tbody = document.getElementById('hmsTableBody');
        const countEl = document.getElementById('hmsSearchCount');
        if (!codes || codes.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:40px;color:var(--text-muted);">No matching results</td></tr>';
            countEl.textContent = '0 results';
            return;
        }
        countEl.textContent = codes.length + ' results';
        let html = '';
        for (const entry of codes) {
            const printers = (entry.printers || []).join(', ');
            const wikiUrl = entry.wiki_url || '';
            html += '<tr>';
            html += `<td class="hms-col-code"><code class="hms-code-tag">${this._escapeHtml(entry.hms_code)}</code></td>`;
            html += `<td class="hms-col-desc">${this._escapeHtml(entry.description)}</td>`;
            html += `<td class="hms-col-printers"><span class="hms-printer-tags">${this._escapeHtml(printers)}</span></td>`;
            html += '<td class="hms-col-link">';
            if (wikiUrl) {
                html += `<a href="https://wiki.bambulab.com${wikiUrl}" target="_blank" rel="noopener" class="hms-wiki-link" title="View Wiki">`;
                html += '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
                html += '</a>';
            }
            html += '</td>';
            html += '</tr>';
        }
        tbody.innerHTML = html;
    }
}

const manager = new PrinterApp();

// ==================== Global Modal Functions ====================

function showAddPrinterModal() {
    document.getElementById('addPrinterModal').classList.add('active');
}

function closeAddPrinterModal() {
    document.getElementById('addPrinterModal').classList.remove('active');
    document.getElementById('addPrinterForm').reset();
}

function closeToolboxLinkModal() {
    document.getElementById('toolboxLinkModal').classList.remove('active');
    document.getElementById('toolboxLinkForm').reset();
}

function addPrinter(event) {
    event.preventDefault();
    const data = {
        name: document.getElementById('printerName').value.trim(),
        ip_address: document.getElementById('printerIP').value.trim(),
        access_code: document.getElementById('printerCode').value.trim(),
        serial_number: document.getElementById('printerSerial').value.trim(),
        model: document.getElementById('printerModel').value,
        force_raw_mode: document.getElementById('printerRawMode').checked
    };
    manager.addPrinter(data);
}

function showQueueModal() {
    const select = document.getElementById('queuePrinter');
    select.innerHTML = manager.printers.map(p =>
        `<option value="${p.id}">${manager.escapeHtml(p.name)}</option>`
    ).join('');
    if (manager.printers.length === 0) {
        select.innerHTML = '<option value="">Please add printer first</option>';
    }
    manager._queueFile = null;
    document.getElementById('queueFileInfo').style.display = 'none';
    document.getElementById('queueUploadZone').style.borderColor = '';
    document.getElementById('queueFileInput').value = '';
    document.getElementById('queueFileSelect').innerHTML = '<option value="">Select existing file from printer...</option>';
    manager.populateRobotSelects();
    document.getElementById('queueModal').classList.add('active');
}

function closeQueueModal() {
    manager._queueFile = null;
    document.getElementById('queueFileInfo').style.display = 'none';
    document.getElementById('queueUploadZone').style.borderColor = '';
    document.getElementById('queueFileInput').value = '';
    document.getElementById('queueModal').classList.remove('active');
    document.getElementById('queueForm').reset();
}

function closeAmsMappingModal() {
    document.getElementById('amsMappingModal').classList.remove('active');
}

function addQueueItem(event) {
    event.preventDefault();
    const data = {
        printer_id: document.getElementById('queuePrinter').value,
        file_name: document.getElementById('queueFileName').value.trim(),
        material: document.getElementById('queueMaterial').value,
        estimated_time: parseInt(document.getElementById('queueTime').value) || 0,
        priority: parseInt(document.getElementById('queuePriority').value),
        notes: document.getElementById('queueNotes').value.trim(),
        robot_id: document.getElementById('queueRobotId').value,
        subsystem: document.getElementById('queueSubsystem').value,
        assigned_to: document.getElementById('queueAssignedTo').value.trim(),
    };
    manager.addQueueItem(data);
}

function showFilamentModal() {
    document.getElementById('filEditId').value = '';
    document.getElementById('filamentModalTitle').textContent = 'Add Filament';
    document.getElementById('filamentSubmitBtn').textContent = 'Add Filament';
    document.getElementById('filamentForm').reset();
    document.getElementById('filPreset').value = '';
    document.getElementById('filColor').value = '#3B82F6';
    document.getElementById('filWeight').value = '1000';
    document.getElementById('filamentModal').classList.add('active');
    manager.loadFilamentPresets();
}

function closeFilamentModal() {
    document.getElementById('filamentModal').classList.remove('active');
    document.getElementById('filamentForm').reset();
}

function showConsumptionModal(filamentId, currentRemaining, filamentName) {
    document.getElementById('consumptionFilamentId').value = filamentId;
    document.getElementById('consumptionFilamentName').textContent = filamentName;
    document.getElementById('consumptionCurrentWeight').textContent = currentRemaining + 'g';
    document.getElementById('consumptionNewWeight').value = currentRemaining;
    document.getElementById('consumptionModal').classList.add('active');
}

function closeConsumptionModal() {
    document.getElementById('consumptionModal').classList.remove('active');
}

function submitConsumptionForm(event) {
    event.preventDefault();
    const filamentId = document.getElementById('consumptionFilamentId').value;
    const newWeight = parseFloat(document.getElementById('consumptionNewWeight').value);
    if (isNaN(newWeight) || newWeight < 0) {
        manager.showToast(t('toast.invalid_weight'), 'error');
        return;
    }
    fetch(`/api/filaments/${filamentId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remaining_weight: newWeight })
    }).then(res => res.json()).then(() => {
        manager.showToast(t('toast.consumption_updated'), 'success');
        closeConsumptionModal();
        manager.loadFilaments();
    }).catch(() => {
        manager.showToast(t('toast.update_failed'), 'error');
    });
}

function submitFilamentForm(event) {
    event.preventDefault();
    const editId = document.getElementById('filEditId').value;
    const data = {
        material: document.getElementById('filMaterial').value,
        brand: document.getElementById('filBrand').value.trim(),
        color: document.getElementById('filColor').value,
        color_name: document.getElementById('filColorName').value.trim(),
        total_weight: parseFloat(document.getElementById('filWeight').value),
        spool_weight: parseFloat(document.getElementById('filSpoolWeight').value) || 0,
        price: parseFloat(document.getElementById('filPrice').value) || 0,
        low_stock_threshold: parseFloat(document.getElementById('filThreshold').value) || 200,
        batch_number: document.getElementById('filBatch').value.trim(),
        opened_date: document.getElementById('filOpenedDate').value,
        notes: document.getElementById('filNotes').value.trim(),
    };
    if (editId) {
        manager.updateFilamentData(editId, data);
    } else {
        manager.addFilamentData(data);
    }
}

function showRobotModal() {
    manager.renderRobotListInModal();
    document.getElementById('robotModal').classList.add('active');
}

function closeRobotModal() {
    document.getElementById('robotModal').classList.remove('active');
    document.getElementById('robotForm').reset();
}

function addRobot(event) {
    event.preventDefault();
    const data = {
        name: document.getElementById('robotName').value.trim(),
        year: document.getElementById('robotYear').value.trim(),
        type: document.getElementById('robotType').value,
        notes: document.getElementById('robotNotes').value.trim(),
    };
    manager.addRobotData(data);
    document.getElementById('robotForm').reset();
}

function showCompetitionModal() {
    document.getElementById('competitionModal').classList.add('active');
}

function closeCompetitionModal() {
    document.getElementById('competitionModal').classList.remove('active');
    const form = document.getElementById('competitionForm');
    form.reset();
    delete form.dataset.editId;
}

function addCompetition(event) {
    event.preventDefault();
    const form = document.getElementById('competitionForm');
    const data = {
        name: document.getElementById('compName').value.trim(),
        start_date: document.getElementById('compStartDate').value,
        end_date: document.getElementById('compEndDate').value,
        location: document.getElementById('compLocation').value.trim(),
        notes: document.getElementById('compNotes').value.trim(),
    };
    const editId = form.dataset.editId;
    if (editId) {
        // Update mode
        fetch(`/api/competitions/${editId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        }).then(() => {
            delete form.dataset.editId;
            form.reset();
            closeCompetitionModal();
            manager.loadCompetitions();
            if (manager._compDetailId === editId) manager.loadCompetitionDetail(editId);
            manager.showToast(t('toast.updated'), 'success');
        }).catch(() => manager.showToast(t('toast.update_failed'), 'error'));
    } else {
        manager.addCompetitionData(data);
        form.reset();
    }
}

function showMessagesModal() {
    manager.renderMessagesModal();
    document.getElementById('messagesModal').classList.add('active');
}

function closeMessagesModal() {
    document.getElementById('messagesModal').classList.remove('active');
}

// Close modals on overlay click
['addPrinterModal', 'queueModal', 'filamentModal', 'robotModal', 'competitionModal', 'consumptionModal', 'messagesModal'].forEach(id => {
    document.getElementById(id).addEventListener('click', function(e) {
        if (e.target === this) {
            this.classList.remove('active');
        }
    });
});
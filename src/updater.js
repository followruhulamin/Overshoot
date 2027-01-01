// In-app updater UI and pure helper logic.
// Keep top-level pure so Node tests can import helpers without window.__TAURI__ or DOM.

import { isWindows } from './platform.js';

const RELEASES_URL = 'https://github.com/followruhulamin/Overshoot/releases';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const PERIODIC_CHECK_MS = 30 * 60 * 1000;
const LAUNCH_CHECK_DELAY_MS = 2500;

export function compareVersions(v1, v2) {
  const parse = (raw) =>
    String(raw ?? '')
      .trim()
      .replace(/^v/, '')
      .split('-')[0]
      .split('.')
      .map((part) => parseInt(part, 10) || 0);
  const p1 = parse(v1);
  const p2 = parse(v2);
  const len = Math.max(p1.length, p2.length);
  for (let i = 0; i < len; i++) {
    const a = p1[i] ?? 0;
    const b = p2[i] ?? 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

export function shouldCheckForUpdates(settings, now = Date.now()) {
  if (!settings || settings.auto_check_updates === false || settings.update_check_frequency === 'never') {
    return false;
  }
  const lastCheckStr = settings.last_update_check;
  if (!lastCheckStr) return true;
  const lastCheck = new Date(lastCheckStr).getTime();
  if (Number.isNaN(lastCheck)) return true;

  const diffMs = now - lastCheck;
  const frequency = settings.update_check_frequency || 'daily';
  switch (frequency) {
    case 'daily':
      return diffMs >= ONE_DAY_MS;
    case 'weekly':
      return diffMs >= 7 * ONE_DAY_MS;
    case 'monthly':
      return diffMs >= 30 * ONE_DAY_MS;
    default:
      return diffMs >= ONE_DAY_MS;
  }
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

export function formatLastChecked(isoStr) {
  if (!isoStr) return 'Never checked';
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return 'Never checked';
  return `${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${date.toLocaleDateString()}`;
}

export function formatReleaseDate(isoStr) {
  if (!isoStr) return '';
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function stageMessage(stage) {
  switch (stage) {
    case 'started':
      return 'Connecting to GitHub release download...';
    case 'progress':
      return 'Downloading release update...';
    case 'verifying':
      return 'Verifying cryptographic signature & applying...';
    case 'restarting':
      return 'Restarting Overshoot to complete update...';
    default:
      return 'Updating Overshoot...';
  }
}

export function initUpdater({ toast } = {}) {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const $ = (id) => document.getElementById(id);

  const state = {
    appVersion: '0.1.0',
    settings: {
      auto_check_updates: true,
      update_check_frequency: 'daily',
      auto_update: true,
      last_update_check: null,
    },
    availableUpdate: null,
    isChecking: false,
    isUpdating: false,
    progress: { stage: 'started', downloaded: 0, total: null, percent: 0 },
    statusText: null,
    errorMessage: null,
  };

  function updateHeader() {
    const btn = $('updates-btn');
    if (btn) btn.textContent = `v${state.appVersion}`;
    const pill = $('update-pill');
    if (!pill) return;
    if (state.availableUpdate) {
      pill.textContent = `Update to v${state.availableUpdate.version}`;
      pill.title = `Overshoot v${state.availableUpdate.version} is available. Click to review.`;
      pill.hidden = false;
    } else {
      pill.hidden = true;
    }
  }

  function renderProgressBlock(prefix) {
    const box = $(`${prefix}-progress`);
    if (!box) return;
    box.hidden = !state.isUpdating;
    if (!state.isUpdating) return;
    const { stage, downloaded, total, percent } = state.progress;
    $(`${prefix}-progress-label`).textContent = stageMessage(stage);
    $(`${prefix}-progress-pct`).textContent = percent !== null && percent !== undefined ? `${percent}%` : '';
    $(`${prefix}-progress-bar`).style.width = `${percent ?? 0}%`;
    const bytes = $(`${prefix}-progress-bytes`);
    if (total && total > 0) {
      bytes.textContent = `${formatBytes(downloaded)} / ${formatBytes(total)}`;
      bytes.hidden = false;
    } else {
      bytes.hidden = true;
    }
  }

  function renderErrorBlock(prefix) {
    const box = $(`${prefix}-error`);
    if (!box) return;
    box.hidden = !state.errorMessage;
    if (!state.errorMessage) return;
    $(`${prefix}-error-text`).textContent = state.errorMessage;
    const manualBtn = $(`${prefix}-error-manual`);
    if (manualBtn && state.availableUpdate) {
      manualBtn.textContent = isWindows ? `Download version ${state.availableUpdate.version} manually` : `Download Overshoot_v${state.availableUpdate.version}.zip manually`;
    }
  }

  function renderUpdateModal() {
    const update = state.availableUpdate;
    if (!update) return;
    const canAutoInstall = update.kind === 'available';

    $('update-close').hidden = state.isUpdating;
    $('update-later').hidden = state.isUpdating;
    $('update-current-ver').textContent = `v${state.appVersion}`;
    $('update-latest-ver').textContent = `v${update.version}`;
    $('update-notes-wrap').hidden = !update.body;
    $('update-notes').textContent = update.body || '';
    const dateText = formatReleaseDate(update.date);
    $('update-date').textContent = dateText;
    $('update-date').hidden = !dateText;

    const actionBtn = $('update-install');
    actionBtn.disabled = state.isUpdating;
    if (state.isUpdating) {
      actionBtn.textContent = 'Updating...';
    } else if (canAutoInstall) {
      actionBtn.textContent = 'Update & Restart';
    } else {
      actionBtn.textContent = 'View Release';
    }

    renderProgressBlock('update');
    renderErrorBlock('update');
  }

  function renderSettingsModal() {
    const update = state.availableUpdate;
    const hasUpdate = Boolean(update);
    const isError = Boolean(state.statusText && /could not reach|error|failed|unable/i.test(state.statusText));
    const isGithubOnly = Boolean(update && update.kind === 'github_only');

    $('us-available').hidden = !hasUpdate;
    $('us-status').hidden = hasUpdate;

    if (update) {
      $('us-avail-title').textContent = `Overshoot v${update.version}`;
      $('us-avail-current').textContent = `Currently installed: v${state.appVersion}`;
      $('us-avail-actions').hidden = state.isUpdating;
      $('us-avail-install').textContent = update.kind === 'available' ? 'Download & Restart' : 'View Release';
      $('us-avail-notes-wrap').hidden = !update.body;
      $('us-avail-notes').textContent = update.body || '';
      renderProgressBlock('us');
      renderErrorBlock('us');
    } else {
      const card = $('us-status-icon');
      card.dataset.tone = isError ? 'warn' : state.isChecking ? 'checking' : isGithubOnly ? 'update' : 'ok';
      card.textContent = isError ? '!' : state.isChecking ? '↻' : '✓';
      $('us-status-title').textContent = isError
        ? 'Unable to Check for Updates'
        : state.isChecking
          ? 'Checking for Updates...'
          : 'Overshoot is up to date';
      $('us-status-version').textContent = `v${state.appVersion}`;
      $('us-status-detail').textContent = state.statusText || `Last checked: ${formatLastChecked(state.settings.last_update_check)}`;
      $('us-status-detail').classList.toggle('warn', isError);
      $('us-check-btn').disabled = state.isChecking;
      $('us-check-btn').textContent = state.isChecking ? 'Checking...' : 'Check for Updates';
    }

    const autoCheckOn = state.settings.auto_check_updates !== false && state.settings.update_check_frequency !== 'never';
    $('us-toggle-check').setAttribute('aria-checked', String(autoCheckOn));
    $('us-frequency').value = autoCheckOn ? state.settings.update_check_frequency || 'daily' : 'never';
    $('us-toggle-auto').setAttribute('aria-checked', String(Boolean(state.settings.auto_update)));
  }

  function render() {
    updateHeader();
    renderUpdateModal();
    renderSettingsModal();
  }

  async function saveSettings(next) {
    state.settings = next;
    render();
    try {
      const saved = await invoke('save_update_settings', { settings: next });
      state.settings = saved;
      render();
    } catch (err) {
      toast?.(`Could not save update settings. ${err?.message ?? err}`);
    }
  }

  function recordCheckTimestamp() {
    const updated = { ...state.settings, last_update_check: new Date().toISOString() };
    saveSettings(updated);
  }

  function openUpdateModal() {
    if (!state.availableUpdate) return;
    render();
    const settingsDialog = $('updates-settings');
    if (settingsDialog?.open) settingsDialog.close();
    const modal = $('update-modal');
    if (modal && !modal.open) modal.showModal();
  }

  function openSettingsModal() {
    render();
    const dialog = $('updates-settings');
    if (dialog && !dialog.open) dialog.showModal();
  }

  async function checkForUpdates(manual = false) {
    if (state.isChecking) return;
    if (!manual && !shouldCheckForUpdates(state.settings)) return;

    state.isChecking = true;
    state.statusText = 'Checking for updates...';
    state.errorMessage = null;
    render();

    try {
      const result = await invoke('check_for_update');
      recordCheckTimestamp();

      if (result.status === 'available') {
        state.availableUpdate = { kind: 'available', ...result };
        state.statusText = `Update v${result.version} available!`;
        render();
        const anyDialogOpen = Boolean(document.querySelector('dialog[open]'));
        if (!anyDialogOpen) openUpdateModal();
      } else if (result.status === 'github_only') {
        state.availableUpdate = { kind: 'github_only', ...result };
        state.statusText = `Update v${result.version} available on GitHub!`;
        render();
        if (manual && !$('updates-settings')?.open) openUpdateModal();
      } else {
        state.availableUpdate = null;
        state.statusText = `Overshoot is up to date (v${state.appVersion})`;
        render();
      }
    } catch (err) {
      console.warn('[Overshoot] Update check failed:', err);
      state.statusText = manual ? 'Could not reach update server' : null;
      render();
    } finally {
      state.isChecking = false;
      render();
    }
  }

  async function installUpdate() {
    if (!state.availableUpdate || state.isUpdating) return;
    if (state.availableUpdate.kind !== 'available') {
      await openReleasePage();
      return;
    }

    state.isUpdating = true;
    state.errorMessage = null;
    state.progress = { stage: 'started', downloaded: 0, total: null, percent: 0 };
    render();

    try {
      await invoke('install_update');
    } catch (err) {
      console.error('[Overshoot] Update installation failed:', err);
      state.errorMessage = err?.message || String(err) || 'Failed to download and install update.';
      state.isUpdating = false;
      render();
    }
  }

  async function manualDownload() {
    if (!state.availableUpdate?.manual_download_url) return;
    try {
      await invoke('open_url', { url: state.availableUpdate.manual_download_url });
    } catch (err) {
      toast?.(`Could not open download link. ${err?.message ?? err}`);
    }
  }

  async function openReleasePage() {
    const url = state.availableUpdate?.release_url || RELEASES_URL;
    try {
      await invoke('open_url', { url });
    } catch (err) {
      toast?.(`Could not open release page. ${err?.message ?? err}`);
    }
  }

  async function openAllReleases() {
    try {
      await invoke('open_url', { url: RELEASES_URL });
    } catch (err) {
      toast?.(`Could not open GitHub Releases. ${err?.message ?? err}`);
    }
  }

  // Header buttons
  $('update-pill').onclick = openUpdateModal;
  $('updates-btn').onclick = openSettingsModal;

  // Update modal actions
  $('update-close').onclick = () => $('update-modal').close();
  $('update-later').onclick = () => $('update-modal').close();
  $('update-manual').onclick = manualDownload;
  $('update-error-manual').onclick = manualDownload;
  $('update-install').onclick = installUpdate;
  $('update-modal').addEventListener('cancel', (e) => {
    if (state.isUpdating) e.preventDefault();
  });

  // Update settings modal actions
  $('us-close').onclick = () => $('updates-settings').close();
  $('us-check-btn').onclick = () => checkForUpdates(true);
  $('us-avail-manual').onclick = manualDownload;
  $('us-error-manual').onclick = manualDownload;
  $('us-avail-install').onclick = installUpdate;
  $('us-github-links').onclick = openAllReleases;

  $('us-toggle-check').onclick = () => {
    const willBeEnabled = state.settings.auto_check_updates === false || state.settings.update_check_frequency === 'never';
    saveSettings({
      ...state.settings,
      auto_check_updates: willBeEnabled,
      update_check_frequency: willBeEnabled
        ? state.settings.update_check_frequency === 'never'
          ? 'daily'
          : state.settings.update_check_frequency || 'daily'
        : 'never',
    });
  };

  $('us-frequency').onchange = (e) => {
    const freq = e.target.value;
    saveSettings({
      ...state.settings,
      auto_check_updates: freq !== 'never',
      update_check_frequency: freq,
    });
  };

  $('us-toggle-auto').onclick = () => {
    saveSettings({ ...state.settings, auto_update: !state.settings.auto_update });
  };

  // Live download progress from Rust
  listen('update-progress', ({ payload }) => {
    if (!payload) return;
    state.progress = {
      stage: payload.stage ?? state.progress.stage,
      downloaded: payload.downloaded ?? state.progress.downloaded,
      total: payload.total !== undefined ? payload.total : state.progress.total,
      percent: payload.percent !== undefined ? payload.percent : state.progress.percent,
    };
    render();
  });

  // Load initial state, then run scheduled update checks
  Promise.all([
    invoke('get_app_version').catch(() => '0.1.0'),
    invoke('get_update_settings').catch(() => state.settings),
  ]).then(([version, settings]) => {
    state.appVersion = version;
    state.settings = { ...state.settings, ...settings };
    render();
    setTimeout(() => checkForUpdates(false), LAUNCH_CHECK_DELAY_MS);
    setInterval(() => checkForUpdates(false), PERIODIC_CHECK_MS);
  });

  render();
  return { openSettingsModal, openUpdateModal, checkForUpdates };
}

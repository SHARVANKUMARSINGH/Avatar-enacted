// Main UI Controller for Avatar Enacted Studio

import { WasmRigger, BONE_DEFS } from './wasmRigger.js';
import {
  loadBundleFromSample,
  loadBundleFromBackendData,
  loadBundleFromFiles,
  buildProceduralAvatarBundle,
  compileRiggedScene,
  exportSceneToGLB,
} from './avatarBuilder.js';
import { StudioViewport } from './viewport.js';

const STORAGE_KEY = 'avatar_enacted_settings_v1';

class AvatarStudioApp {
  constructor() {
    this.wasmRigger = new WasmRigger('./wasm/rblx_rigger.wasm');
    this.viewport = new StudioViewport(document.getElementById('viewport-canvas'));
    this.settings = this._loadSettings();
    this.backendConnected = false;
    this.samples = { users: [], items: [] };
    this.currentBundle = null;
    this.currentCompiled = null;
    this.selectedBoneIndex = 3; // Head
    this.boneRotations = new Map();

    this._bindDom();
    this._boot();
  }

  _loadSettings() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch (_) {
      return {};
    }
  }

  _saveSettings(next) {
    this.settings = next;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (_) {
      // Ignore private browsing storage error
    }
  }

  _apiBase() {
    if (this.settings.apiBase && this.settings.apiBase.trim()) {
      return this.settings.apiBase.trim().replace(/\/+$/, '');
    }
    // Same-origin when served via Express; empty when on static GitHub Pages without override
    return '';
  }

  _apiHeaders() {
    const h = {};
    if (this.settings.robloxKey) h['x-roblox-api-key'] = this.settings.robloxKey.trim();
    if (this.settings.robloxCookie) h['x-roblox-cookie'] = this.settings.robloxCookie.trim();
    return h;
  }

  async _fetchApi(path) {
    const base = this._apiBase();
    // On github.io without configured apiBase, avoid noisy 404 unless user configured backend
    if (!base && window.location.hostname.endsWith('github.io')) {
      throw new Error('NO_BACKEND_GITHUB_PAGES');
    }
    const url = `${base}${path}`;
    const res = await fetch(url, { headers: this._apiHeaders() });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(`Backend unavailable (${res.status})`);
    }
    const json = await res.json();
    if (!res.ok) {
      const err = new Error(json?.error?.message || `HTTP ${res.status}`);
      err.code = json?.error?.code || 'E_HTTP';
      throw err;
    }
    return json;
  }

  _toast(msg, isError = false) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = `toast show${isError ? ' err' : ''}`;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      el.classList.remove('show');
    }, isError ? 5200 : 3200);
  }

  _bindDom() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
      });
    });

    // Source fetches
    document.getElementById('btn-fetch-user').addEventListener('click', () => this.loadUserByInput());
    document.getElementById('input-username').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.loadUserByInput();
    });
    document.getElementById('btn-fetch-item').addEventListener('click', () => this.loadItemByInput());
    document.getElementById('input-itemid').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.loadItemByInput();
    });
    document.getElementById('btn-fetch-group').addEventListener('click', () => this.inspectGroup());
    document.getElementById('btn-fetch-game').addEventListener('click', () => this.inspectGame());

    // Local file dropzone
    const dropzone = document.getElementById('dropzone');
    const fileInput = document.getElementById('file-input');
    document.getElementById('btn-pick-files').addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      this.loadLocalFiles(e.dataTransfer.files);
    });
    fileInput.addEventListener('change', (e) => this.loadLocalFiles(e.target.files));

    // Compiler options
    const rangeHeight = document.getElementById('range-height');
    const rangeBlend = document.getElementById('range-blend');
    rangeHeight.addEventListener('input', () => {
      document.getElementById('val-height').textContent = `${Number(rangeHeight.value).toFixed(2)} m`;
    });
    rangeBlend.addEventListener('input', () => {
      document.getElementById('val-blend').textContent = `${rangeBlend.value}%`;
    });
    document.getElementById('btn-recompile').addEventListener('click', () => {
      if (this.currentBundle) this.compileAndRender(this.currentBundle);
    });

    // Viewport pose presets & toggles
    document.querySelectorAll('#pose-group .hud-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#pose-group .hud-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.viewport.setPoseMode(btn.dataset.pose);
      });
    });

    const toggleHud = (id, fn) => {
      const el = document.getElementById(id);
      el.addEventListener('click', () => {
        el.classList.toggle('active');
        fn(el.classList.contains('active'));
      });
    };
    toggleHud('btn-toggle-bones', (on) => this.viewport.setShowSkeleton(on));
    toggleHud('btn-toggle-wire', (on) => this.viewport.setWireframe(on));
    toggleHud('btn-toggle-spin', (on) => this.viewport.setAutoRotate(on));
    document.getElementById('btn-frame-cam').addEventListener('click', () => this.viewport.frameAvatar());

    // Manual joint sliders
    ['x', 'y', 'z'].forEach((axis) => {
      const slider = document.getElementById(`rot-${axis}`);
      slider.addEventListener('input', () => {
        const deg = Number(slider.value);
        document.getElementById(`val-rot-${axis}`).textContent = `${deg}°`;
        const rad = (deg * Math.PI) / 180;
        const cur = this.boneRotations.get(this.selectedBoneIndex) || { x: 0, y: 0, z: 0 };
        cur[axis] = deg;
        this.boneRotations.set(this.selectedBoneIndex, cur);
        document.querySelectorAll('#pose-group .hud-btn').forEach((b) => b.classList.remove('active'));
        this.viewport.setBoneEuler(this.selectedBoneIndex, axis, rad);
      });
    });

    document.getElementById('btn-reset-pose').addEventListener('click', () => {
      this.boneRotations.clear();
      this._syncJointSliders();
      this.viewport.resetManualPose();
      document.querySelectorAll('#pose-group .hud-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.pose === 'rest');
      });
    });

    // Exports
    document.getElementById('btn-export-glb').addEventListener('click', () => this.handleExportGLB());
    document.getElementById('btn-download-atlas').addEventListener('click', () => this.handleDownloadAtlas());
    document.getElementById('btn-download-zip').addEventListener('click', () => this.handleDownloadZip());

    // Settings modal
    const modal = document.getElementById('settings-modal');
    document.getElementById('btn-open-settings').addEventListener('click', () => {
      document.getElementById('cfg-api-base').value = this.settings.apiBase || '';
      document.getElementById('cfg-roblox-key').value = this.settings.robloxKey || '';
      document.getElementById('cfg-roblox-cookie').value = this.settings.robloxCookie || '';
      modal.classList.add('open');
    });
    document.getElementById('btn-close-settings').addEventListener('click', () => modal.classList.remove('open'));
    document.getElementById('btn-clear-settings').addEventListener('click', () => {
      this._saveSettings({});
      document.getElementById('cfg-api-base').value = '';
      document.getElementById('cfg-roblox-key').value = '';
      document.getElementById('cfg-roblox-cookie').value = '';
      modal.classList.remove('open');
      this._checkBackend();
    });
    document.getElementById('btn-save-settings').addEventListener('click', () => {
      this._saveSettings({
        apiBase: document.getElementById('cfg-api-base').value.trim(),
        robloxKey: document.getElementById('cfg-roblox-key').value.trim(),
        robloxCookie: document.getElementById('cfg-roblox-cookie').value.trim(),
      });
      modal.classList.remove('open');
      this._checkBackend();
      this._toast('Saved API settings');
    });
  }

  async _boot() {
    // Initialize WebAssembly engine
    try {
      await this.wasmRigger.init();
      document.getElementById('wasm-dot').className = 'dot ok';
      document.getElementById('wasm-label').textContent = `WASM Ready (${(this.wasmRigger.wasmByteLength / 1024).toFixed(1)} KB)`;
    } catch (err) {
      document.getElementById('wasm-dot').className = 'dot err';
      document.getElementById('wasm-label').textContent = 'WASM Error';
      this._toast(`WebAssembly init failed: ${err.message}`, true);
    }

    await this._checkBackend();
    await this._loadSamplesManifest();

    const defaultSample =
      this.samples.users.find((u) => u.name.toLowerCase() === 'roblox') || this.samples.users[0];
    if (defaultSample) {
      await this.loadSampleUser(defaultSample);
    }
  }

  async _checkBackend() {
    const dot = document.getElementById('api-dot');
    const label = document.getElementById('api-label');
    try {
      const health = await this._fetchApi('/api/v1/health');
      this.backendConnected = true;
      dot.className = 'dot ok';
      label.textContent = health.data?.robloxAuthConfigured
        ? 'Backend Connected (Auth Ready)'
        : 'Backend Connected';
    } catch (_) {
      this.backendConnected = false;
      dot.className = 'dot warn';
      label.textContent = 'Static Client Mode (WASM)';
    }
  }

  async _loadSamplesManifest() {
    try {
      if (this.backendConnected) {
        const res = await this._fetchApi('/api/v1/samples');
        this.samples = res.data;
      } else {
        const res = await fetch('./cdn/samples.json');
        this.samples = await res.json();
      }
    } catch (_) {
      this.samples = { users: [], items: [] };
    }

    const userWrap = document.getElementById('sample-user-chips');
    userWrap.innerHTML = '';
    for (const u of this.samples.users || []) {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.textContent = u.name;
      chip.addEventListener('click', () => {
        document.getElementById('input-username').value = u.name;
        this.loadSampleUser(u);
      });
      userWrap.appendChild(chip);
    }

    const itemWrap = document.getElementById('sample-item-chips');
    itemWrap.innerHTML = '';
    for (const item of this.samples.items || []) {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.textContent = `#${item.name}`;
      chip.addEventListener('click', () => {
        document.getElementById('input-itemid').value = item.name;
        this.loadSampleItem(item);
      });
      itemWrap.appendChild(chip);
    }
  }

  _renderProfileCard(slotId, info) {
    const slot = document.getElementById(slotId);
    if (!info) {
      slot.innerHTML = '';
      return;
    }
    const imgHtml = info.imageUrl
      ? `<img src="${info.imageUrl}" alt="${info.title}" />`
      : `<div style="width:48px;height:48px;border-radius:8px;background:#1e293b;display:grid;place-items:center;font-weight:700;">3D</div>`;
    slot.innerHTML = `
      <div class="profile-card">
        ${imgHtml}
        <div class="profile-meta">
          <div class="profile-name">${info.title}</div>
          <div class="profile-sub">${info.subtitle}</div>
        </div>
      </div>
    `;
  }

  async loadSampleUser(sample) {
    try {
      this._toast(`Loading cached 3D avatar ${sample.name}...`);
      const bundle = await loadBundleFromSample(sample);
      if (this.backendConnected) {
        try {
          const prof = await this._fetchApi(`/api/v1/user/detail?u=${encodeURIComponent(sample.name)}`);
          bundle.detail = prof.data;
        } catch (_) {
          // Optional metadata enrichment
        }
      }
      this._renderProfileCard('user-profile-slot', {
        title: bundle.detail?.displayName || sample.name,
        subtitle: `Cached 3D OBJ • ${sample.textures.length} texture(s)`,
        imageUrl: bundle.detail?.imageUrl || null,
      });
      await this.compileAndRender(bundle);
    } catch (err) {
      this._toast(err.message, true);
    }
  }

  async loadSampleItem(sample) {
    try {
      this._toast(`Loading cached item #${sample.name}...`);
      const bundle = await loadBundleFromSample(sample);
      this._renderProfileCard('item-profile-slot', {
        title: `Asset #${sample.name}`,
        subtitle: `Cached 3D OBJ • ${sample.textures.length} texture(s)`,
        imageUrl: null,
      });
      await this.compileAndRender(bundle);
    } catch (err) {
      this._toast(err.message, true);
    }
  }

  async loadUserByInput() {
    const username = document.getElementById('input-username').value.trim();
    if (!username) return this._toast('Enter a Roblox username first', true);

    // If backend isn't connected, try matching cached samples first
    const cachedMatch = (this.samples.users || []).find(
      (u) => u.name.toLowerCase() === username.toLowerCase()
    );
    if (!this.backendConnected) {
      if (cachedMatch) return this.loadSampleUser(cachedMatch);
      return this._toast(
        'Static GitHub Pages mode: open "API & Auth" to connect a backend, or load cached samples / Local OBJ.',
        true
      );
    }

    try {
      this._toast(`Fetching ${username} from rblxapi_backend...`);
      const res = await this._fetchApi(`/api/v1/user/obj3d?u=${encodeURIComponent(username)}`);
      const bundle = await loadBundleFromBackendData(res.data, username);
      this._renderProfileCard('user-profile-slot', {
        title: bundle.detail?.displayName || bundle.name,
        subtitle: `${res.data.source} • ${bundle.avatar?.playerAvatarType || 'R15'} • ${bundle.textures.length} tex`,
        imageUrl: bundle.detail?.imageUrl || null,
      });
      await this.compileAndRender(bundle);
    } catch (err) {
      if (err.code === 'E_ROBLOX_AUTH') {
        // Fallback: fetch public avatar scales & BrickColors and construct procedural R15/R6 rig
        try {
          const profRes = await this._fetchApi(`/api/v1/user/avatar?u=${encodeURIComponent(username)}`);
          const { detail, avatar } = profRes.data;
          const bundle = await buildProceduralAvatarBundle(detail.name || username, avatar, detail);
          this._renderProfileCard('user-profile-slot', {
            title: `${detail.displayName || username} (Profile Rig)`,
            subtitle: `${avatar.playerAvatarType} • Live Colors & Scales (Set API Key for full accessories)`,
            imageUrl: detail.imageUrl,
          });
          await this.compileAndRender(bundle);
          this._toast('Built live R15/R6 rig from public profile (set Roblox API Key in Settings for full 3D hats/meshes).');
          return;
        } catch (fallbackErr) {
          return this._toast(fallbackErr.message, true);
        }
      }
      if (cachedMatch) {
        return this.loadSampleUser(cachedMatch);
      }
      this._toast(err.message, true);
    }
  }

  async loadItemByInput() {
    const itemId = document.getElementById('input-itemid').value.trim();
    if (!itemId) return this._toast('Enter a catalog Item ID first', true);

    const cachedMatch = (this.samples.items || []).find((i) => i.name === itemId);
    if (!this.backendConnected) {
      if (cachedMatch) return this.loadSampleItem(cachedMatch);
      return this._toast('Static mode: connect backend in API & Auth or use cached item samples.', true);
    }

    try {
      this._toast(`Fetching catalog item #${itemId}...`);
      const res = await this._fetchApi(`/api/v1/item/obj3d?i=${encodeURIComponent(itemId)}`);
      const bundle = await loadBundleFromBackendData(res.data, `item_${itemId}`);
      this._renderProfileCard('item-profile-slot', {
        title: bundle.detail?.item_name || `Item #${itemId}`,
        subtitle: `By ${bundle.detail?.creator?.creator_name || 'Creator'} • ${bundle.textures.length} tex`,
        imageUrl: bundle.detail?.imageUrl || null,
      });
      await this.compileAndRender(bundle);
    } catch (err) {
      if (cachedMatch) return this.loadSampleItem(cachedMatch);
      this._toast(err.message, true);
    }
  }

  async loadLocalFiles(fileList) {
    try {
      this._toast('Reading local OBJ/MTL/PNG/ZIP on-device...');
      const bundle = await loadBundleFromFiles(fileList);
      await this.compileAndRender(bundle);
    } catch (err) {
      this._toast(err.message, true);
    }
  }

  async inspectGroup() {
    const gid = document.getElementById('input-group-id').value.trim();
    const out = document.getElementById('api-inspector-output');
    try {
      const json = await this._fetchApi(`/api/v1/group/detail?g=${encodeURIComponent(gid)}`);
      out.textContent = JSON.stringify(json.data, null, 2);
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  }

  async inspectGame() {
    const uid = document.getElementById('input-game-id').value.trim();
    const out = document.getElementById('api-inspector-output');
    try {
      const json = await this._fetchApi(`/api/v1/game/detail?u=${encodeURIComponent(uid)}`);
      out.textContent = JSON.stringify(json.data, null, 2);
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  }

  _getCompilerOptions() {
    return {
      exportMode: document.getElementById('select-export-mode').value,
      targetHeight: Number(document.getElementById('range-height').value) || 2.2,
      smoothBlend: Number(document.getElementById('range-blend').value) / 100,
      atlasSize: Number(document.getElementById('select-atlas-size').value) || 1024,
      rotateY180: document.getElementById('chk-face-front').checked,
    };
  }

  async compileAndRender(bundle) {
    this.currentBundle = bundle;
    const opts = this._getCompilerOptions();
    const compiled = await compileRiggedScene(bundle, this.wasmRigger, opts);
    this.currentCompiled = compiled;

    this.viewport.setCompiledAvatar(compiled);
    this.boneRotations.clear();
    this._syncJointSliders();
    this._renderAtlasPreview(compiled.atlasResult);
    this._renderBoneTree(compiled);

    const rigLabel =
      compiled.rigResult.rigMode === 15
        ? 'R15 (16 Bones)'
        : compiled.rigResult.rigMode === 6
          ? 'R6 (7 Bones)'
          : 'Static / Prop';
    document.getElementById('stat-rig').textContent = rigLabel;
    document.getElementById('stat-tris').textContent = compiled.triangleCount.toLocaleString();
    document.getElementById('stat-wasm-ms').textContent = `${compiled.rigResult.elapsedMs.toFixed(1)} ms`;
    document.getElementById('stat-atlas-ms').textContent = `${compiled.atlasResult.atlasSize}px • ${compiled.atlasResult.elapsedMs.toFixed(1)} ms`;

    document.getElementById('btn-export-glb').disabled = false;
    document.getElementById('btn-download-atlas').disabled = false;
    document.getElementById('btn-download-zip').disabled = false;

    this._toast(`Rigged ${bundle.name} in WebAssembly (${rigLabel})`);
  }

  _renderAtlasPreview(atlasResult) {
    const box = document.getElementById('atlas-preview-box');
    const badge = document.getElementById('atlas-dim-badge');
    badge.textContent = `${atlasResult.atlasSize}×${atlasResult.atlasSize} RGBA`;
    box.innerHTML = '';
    const img = document.createElement('img');
    img.src = atlasResult.atlasCanvas.toDataURL('image/png');
    img.alt = 'Combined Texture Atlas';
    box.appendChild(img);
  }

  _renderBoneTree(compiled) {
    const list = document.getElementById('bone-list');
    list.innerHTML = '';

    const mappedByBone = new Map();
    for (const g of compiled.rigResult.groupResults) {
      if (!mappedByBone.has(g.boneIndex)) mappedByBone.set(g.boneIndex, []);
      mappedByBone.get(g.boneIndex).push(g.name);
    }

    for (const def of BONE_DEFS) {
      const row = document.createElement('div');
      row.className = `bone-item${def.index === this.selectedBoneIndex ? ' active' : ''}`;
      const groups = mappedByBone.get(def.index) || [];
      const badgeText = groups.length > 0 ? groups.join(', ') : 'pivot';
      row.innerHTML = `
        <span>${def.parent >= 0 ? '↳ ' : ''}${def.name}</span>
        <span class="bone-badge">${badgeText}</span>
      `;
      row.addEventListener('click', () => {
        this.selectedBoneIndex = def.index;
        document.getElementById('selected-bone-label').textContent = `Selected: ${def.name}`;
        this._syncJointSliders();
        this._renderBoneTree(compiled);
      });
      list.appendChild(row);
    }
  }

  _syncJointSliders() {
    const rot = this.boneRotations.get(this.selectedBoneIndex) || { x: 0, y: 0, z: 0 };
    ['x', 'y', 'z'].forEach((axis) => {
      document.getElementById(`rot-${axis}`).value = rot[axis];
      document.getElementById(`val-rot-${axis}`).textContent = `${rot[axis]}°`;
    });
  }

  _triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async handleExportGLB() {
    if (!this.currentCompiled) return;
    const btn = document.getElementById('btn-export-glb');
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Compiling .glb...';
    try {
      const { blob, byteLength } = await exportSceneToGLB(this.currentCompiled, {
        keepCurrentPose: false,
      });
      const safeName = (this.currentBundle?.name || 'avatar').replace(/[^A-Za-z0-9_-]/g, '_');
      this._triggerDownload(blob, `${safeName}_prisma3d_rigged.glb`);
      this._toast(`Exported ${safeName}_prisma3d_rigged.glb (${(byteLength / 1024).toFixed(1)} KB)`);
    } catch (err) {
      this._toast(`GLB Export failed: ${err.message}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }

  handleDownloadAtlas() {
    if (!this.currentCompiled?.atlasResult?.atlasCanvas) return;
    this.currentCompiled.atlasResult.atlasCanvas.toBlob((blob) => {
      if (!blob) return;
      const safeName = (this.currentBundle?.name || 'avatar').replace(/[^A-Za-z0-9_-]/g, '_');
      this._triggerDownload(blob, `${safeName}_combined_atlas.png`);
    }, 'image/png');
  }

  async handleDownloadZip() {
    if (!this.currentBundle || typeof window.JSZip === 'undefined') return;
    const zip = new window.JSZip();
    const safeName = (this.currentBundle.name || 'avatar').replace(/[^A-Za-z0-9_-]/g, '_');
    zip.file(`${safeName}.obj`, this.currentBundle.objText);
    if (this.currentBundle.mtlText) zip.file(`${safeName}.mtl`, this.currentBundle.mtlText);
    for (const tex of this.currentBundle.textures || []) {
      const c = document.createElement('canvas');
      c.width = tex.image.width;
      c.height = tex.image.height;
      c.getContext('2d').drawImage(tex.image, 0, 0);
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      if (blob) zip.file(tex.name, blob);
    }
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    this._triggerDownload(zipBlob, `${safeName}_source_obj.zip`);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new AvatarStudioApp();
});

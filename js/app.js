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
import {
  fetchLiveUserBundleDirect,
  fetchGroupDirect,
  fetchGameDirect,
  fetchItemDirect,
} from './robloxClient.js';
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

  _setStageOverlay(visible, title, sub) {
    const el = document.getElementById('stage-placeholder');
    el.classList.toggle('hidden', !visible);
    if (title) document.getElementById('stage-card-title').textContent = title;
    if (sub) document.getElementById('stage-card-sub').textContent = sub;
  }

  clearCurrentCharacter(loadingMessage = null) {
    this.viewport.clear();
    this.currentBundle = null;
    this.currentCompiled = null;
    this.boneRotations.clear();
    this._syncJointSliders();

    document.getElementById('user-profile-slot').innerHTML = '';
    document.getElementById('item-profile-slot').innerHTML = '';
    document.getElementById('bone-list').innerHTML = '';
    document.getElementById('atlas-dim-badge').textContent = '—';
    document.getElementById('atlas-preview-box').innerHTML =
      '<span style="color:var(--text-dim);font-size:11px;">No texture compiled yet</span>';

    document.getElementById('stat-rig').textContent = '—';
    document.getElementById('stat-tris').textContent = '—';
    document.getElementById('stat-wasm-ms').textContent = '—';
    document.getElementById('stat-atlas-ms').textContent = '—';

    document.getElementById('btn-export-glb').disabled = true;
    document.getElementById('btn-download-atlas').disabled = true;
    document.getElementById('btn-download-zip').disabled = true;

    if (loadingMessage) {
      this._setStageOverlay(true, loadingMessage, 'Fetching live Roblox avatar & rigging in WebAssembly...');
    } else {
      this._setStageOverlay(
        true,
        'Load Any Roblox Avatar',
        'Type your Roblox Username or User ID to fetch your avatar, rig it in WebAssembly, and export a Prisma3D-ready .glb.'
      );
    }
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

    // Keep sidebar & center-stage username inputs synced
    const sideInput = document.getElementById('input-username');
    const stageInput = document.getElementById('stage-input-username');
    sideInput.addEventListener('input', () => {
      stageInput.value = sideInput.value;
    });
    stageInput.addEventListener('input', () => {
      sideInput.value = stageInput.value;
    });

    // Source fetches
    document.getElementById('btn-fetch-user').addEventListener('click', () => this.loadUserByInput());
    sideInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.loadUserByInput();
    });
    document.getElementById('stage-btn-load').addEventListener('click', () => this.loadUserByInput());
    stageInput.addEventListener('keydown', (e) => {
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
    document.getElementById('select-rig-type').addEventListener('change', () => {
      this.recompileCurrent();
    });
    document.getElementById('btn-recompile').addEventListener('click', () => {
      this.recompileCurrent();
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
    document.getElementById('btn-clear-stage').addEventListener('click', () => {
      this.clearCurrentCharacter();
      this._toast('Cleared character from stage');
    });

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
      dot.className = 'dot ok';
      label.textContent = 'Client Mode (Direct + WASM)';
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

    const bindSampleChips = (wrapEl) => {
      if (!wrapEl) return;
      wrapEl.innerHTML = '';
      for (const u of this.samples.users || []) {
        const chip = document.createElement('button');
        chip.className = 'chip';
        chip.textContent = u.name;
        chip.addEventListener('click', () => {
          document.getElementById('input-username').value = u.name;
          document.getElementById('stage-input-username').value = u.name;
          this.loadSampleUser(u);
        });
        wrapEl.appendChild(chip);
      }
    };

    bindSampleChips(document.getElementById('sample-user-chips'));
    bindSampleChips(document.getElementById('stage-sample-chips'));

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
    this.clearCurrentCharacter(`Loading ${sample.name}...`);
    try {
      this._toast(`Loading cached 3D avatar ${sample.name}...`);
      const bundle = await loadBundleFromSample(sample);
      if (this.backendConnected) {
        try {
          const prof = await this._fetchApi(`/api/v1/user/detail?u=${encodeURIComponent(sample.name)}`);
          bundle.detail = prof.data;
        } catch (_) {}
      }
      this._renderProfileCard('user-profile-slot', {
        title: bundle.detail?.displayName || sample.name,
        subtitle: `Cached 3D OBJ • ${sample.textures.length} texture(s)`,
        imageUrl: bundle.detail?.imageUrl || null,
      });
      await this.compileAndRender(bundle);
    } catch (err) {
      this._setStageOverlay(true, 'Failed to Load Sample', err.message);
      this._toast(err.message, true);
    }
  }

  async loadSampleItem(sample) {
    this.clearCurrentCharacter(`Loading Item #${sample.name}...`);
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
      this._setStageOverlay(true, 'Failed to Load Item', err.message);
      this._toast(err.message, true);
    }
  }

  async loadUserByInput() {
    const username =
      document.getElementById('input-username').value.trim() ||
      document.getElementById('stage-input-username').value.trim();
    if (!username) {
      this.clearCurrentCharacter();
      return this._toast('Enter a Roblox username or User ID first', true);
    }

    document.getElementById('input-username').value = username;
    document.getElementById('stage-input-username').value = username;

    // Immediately remove the old character so it never stays visible
    this.clearCurrentCharacter(`Loading ${username}...`);

    const cachedMatch = (this.samples.users || []).find(
      (u) => u.name.toLowerCase() === username.toLowerCase()
    );

    // 1. Try local/configured backend first if connected
    if (this.backendConnected) {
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
        return;
      } catch (err) {
        if (err.code !== 'E_ROBLOX_AUTH') {
          if (cachedMatch) return this.loadSampleUser(cachedMatch);
          // Fall through to direct browser lookup if backend had transient error
        }
      }
    }

    // 2. Direct live Roblox lookup in browser (works on GitHub Pages & localhost with zero API key!)
    try {
      this._toast(`Fetching live Roblox avatar for "${username}"...`);
      const live = await fetchLiveUserBundleDirect(username);
      const rigType = document.getElementById('select-rig-type').value;
      const bundle = await buildProceduralAvatarBundle(
        live.detail?.name || username,
        live.avatar,
        live.detail,
        {
          shirtTex: live.shirtTex,
          pantsTex: live.pantsTex,
          tshirtTex: live.tshirtTex,
          faceTex: live.faceTex,
          headMesh: live.headMesh,
          accessories: live.accessories,
        },
        { rigType }
      );

      const extras = [
        live.shirtTex ? 'Shirt' : null,
        live.pantsTex ? 'Pants' : null,
        live.faceTex ? 'Face' : null,
        live.headMesh ? 'Head Mesh' : null,
        live.accessories.length > 0 ? `${live.accessories.length} Acc` : null,
      ]
        .filter(Boolean)
        .join(' + ');

      this._renderProfileCard('user-profile-slot', {
        title: `${live.detail?.displayName || username} (@${live.detail?.name || username})`,
        subtitle: `Live ${bundle.rigType} • ID ${live.uid}${extras ? ` • ${extras}` : ''}`,
        imageUrl: live.detail?.imageUrl || null,
      });

      await this.compileAndRender(bundle);
    } catch (err) {
      if (cachedMatch) {
        return this.loadSampleUser(cachedMatch);
      }
      this._setStageOverlay(true, `Could not load "${username}"`, err.message);
      this._toast(err.message, true);
    }
  }

  async loadItemByInput() {
    const itemId = document.getElementById('input-itemid').value.trim();
    if (!itemId) return this._toast('Enter a catalog Item ID first', true);

    this.clearCurrentCharacter(`Loading Item #${itemId}...`);
    const cachedMatch = (this.samples.items || []).find((i) => i.name === itemId);

    if (this.backendConnected) {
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
        return;
      } catch (_) {}
    }

    if (cachedMatch) {
      return this.loadSampleItem(cachedMatch);
    }

    try {
      const detail = await fetchItemDirect(itemId);
      this._renderProfileCard('item-profile-slot', {
        title: detail.item_name || `Item #${itemId}`,
        subtitle: `By ${detail.creator?.creator_name || 'Creator'} • 3D mesh requires Roblox API Key`,
        imageUrl: detail.imageUrl,
      });
      this._setStageOverlay(
        true,
        detail.item_name || `Item #${itemId}`,
        'Roblox gates uncached 3D catalog item OBJs behind authentication. Configure Roblox API Key in Settings or drop a local .obj/.zip.'
      );
      this._toast('Fetched item details; 3D mesh requires Roblox API Key or local OBJ.');
    } catch (err) {
      this._setStageOverlay(true, `Item #${itemId} Not Found`, err.message);
      this._toast(err.message, true);
    }
  }

  async loadLocalFiles(fileList) {
    this.clearCurrentCharacter('Loading local files...');
    try {
      this._toast('Reading local OBJ/MTL/PNG/ZIP on-device...');
      const bundle = await loadBundleFromFiles(fileList);
      await this.compileAndRender(bundle);
    } catch (err) {
      this._setStageOverlay(true, 'Invalid Local File', err.message);
      this._toast(err.message, true);
    }
  }

  async inspectGroup() {
    const gid = document.getElementById('input-group-id').value.trim();
    const out = document.getElementById('api-inspector-output');
    try {
      const data = this.backendConnected
        ? (await this._fetchApi(`/api/v1/group/detail?g=${encodeURIComponent(gid)}`)).data
        : await fetchGroupDirect(gid);
      out.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  }

  async inspectGame() {
    const uid = document.getElementById('input-game-id').value.trim();
    const out = document.getElementById('api-inspector-output');
    try {
      const data = this.backendConnected
        ? (await this._fetchApi(`/api/v1/game/detail?u=${encodeURIComponent(uid)}`)).data
        : await fetchGameDirect(uid);
      out.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  }

  _getCompilerOptions() {
    return {
      rigType: document.getElementById('select-rig-type').value,
      exportMode: document.getElementById('select-export-mode').value,
      targetHeight: Number(document.getElementById('range-height').value) || 2.2,
      smoothBlend: Number(document.getElementById('range-blend').value) / 100,
      atlasSize: Number(document.getElementById('select-atlas-size').value) || 1024,
      rotateY180: document.getElementById('chk-face-front').checked,
    };
  }

  async recompileCurrent() {
    if (!this.currentBundle) return;
    if (this.currentBundle.liveParams) {
      const lp = this.currentBundle.liveParams;
      const rigType = document.getElementById('select-rig-type').value;
      const rebuilt = await buildProceduralAvatarBundle(
        lp.username,
        lp.avatarProfile,
        lp.detail,
        lp.liveAssets,
        { rigType }
      );
      await this.compileAndRender(rebuilt);
    } else {
      await this.compileAndRender(this.currentBundle);
    }
  }

  async compileAndRender(bundle) {
    this.currentBundle = bundle;
    const opts = this._getCompilerOptions();
    const compiled = await compileRiggedScene(bundle, this.wasmRigger, opts);
    this.currentCompiled = compiled;

    const defs = compiled.boneDefs || BONE_DEFS;
    if (!defs.some((d) => d.index === this.selectedBoneIndex)) {
      const headDef = defs.find((d) => d.name === 'Head') || defs[0];
      this.selectedBoneIndex = headDef ? headDef.index : 0;
    }
    const selDef = defs.find((d) => d.index === this.selectedBoneIndex) || defs[0];
    if (selDef) {
      document.getElementById('selected-bone-label').textContent = `Selected: ${selDef.name}`;
    }

    this._setStageOverlay(false);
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

    const defs = compiled.boneDefs || BONE_DEFS;
    for (const def of defs) {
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

// Three.js WebGL Studio Viewport with Skeleton Overlay, Joint Pivot Markers,
// Turntable, Wireframe, and Procedural Rig Pose Animator.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class StudioViewport {
  constructor(containerEl) {
    this.container = containerEl;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0f17);

    const w = Math.max(containerEl.clientWidth || 800, 1);
    const h = Math.max(containerEl.clientHeight || 600, 1);

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.05, 100);
    this.camera.position.set(1.6, 1.55, 3.6);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    containerEl.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 1.05, 0);
    this.controls.minDistance = 0.7;
    this.controls.maxDistance = 14;

    this._setupLightingAndStage();

    this.currentCompiled = null;
    this.skeletonHelper = null;
    this.jointMarkers = [];
    this.showSkeleton = true;
    this.showWireframe = false;
    this.autoRotate = false;
    this.poseMode = 'rest';
    this.manualAngles = new Map();
    this.clock = new THREE.Clock();

    this._onResize = this._handleResize.bind(this);
    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(this._onResize);
      this._resizeObserver.observe(containerEl);
    }

    this._animate();
  }

  _setupLightingAndStage() {
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
    keyLight.position.set(2.8, 4.8, 3.4);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 15;
    keyLight.shadow.camera.left = -2.5;
    keyLight.shadow.camera.right = 2.5;
    keyLight.shadow.camera.top = 3.5;
    keyLight.shadow.camera.bottom = -0.5;
    keyLight.shadow.bias = -0.0005;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.05);
    rimLight.position.set(-3.0, 2.6, -3.2);
    this.scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xfbbf24, 0.35);
    fillLight.position.set(-2.5, 1.2, 2.5);
    this.scene.add(fillLight);

    const grid = new THREE.GridHelper(10, 20, 0x334155, 0x1e293b);
    grid.position.y = 0.001;
    this.scene.add(grid);

    const floorGeo = new THREE.CircleGeometry(4.5, 48);
    const floorMat = new THREE.ShadowMaterial({ opacity: 0.38 });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
  }

  setCompiledAvatar(compiled) {
    this._clearCurrent();
    this.currentCompiled = compiled;
    this.manualAngles.clear();

    if (!compiled || !compiled.rootGroup) return;

    this.scene.add(compiled.rootGroup);
    this.setWireframe(this.showWireframe);

    if (compiled.bones && compiled.bones.length > 0) {
      this.skeletonHelper = new THREE.SkeletonHelper(compiled.bones[0]);
      this.skeletonHelper.material.linewidth = 2;
      this.skeletonHelper.visible = this.showSkeleton;
      this.scene.add(this.skeletonHelper);

      const markerGeo = new THREE.SphereGeometry(0.026, 12, 12);
      const markerMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        depthTest: false,
        transparent: true,
        opacity: 0.9,
      });
      for (const bone of compiled.bones) {
        const dot = new THREE.Mesh(markerGeo, markerMat);
        dot.renderOrder = 999;
        dot.visible = this.showSkeleton;
        bone.add(dot);
        this.jointMarkers.push(dot);
      }
    }

    this.frameAvatar();
  }

  clear() {
    this._clearCurrent();
    this.manualAngles.clear();
  }

  _clearCurrent() {
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose?.();
      this.skeletonHelper = null;
    }
    for (const dot of this.jointMarkers) {
      dot.parent?.remove(dot);
    }
    this.jointMarkers = [];
    if (this.currentCompiled?.rootGroup) {
      this.scene.remove(this.currentCompiled.rootGroup);
    }
    this.currentCompiled = null;
  }

  frameAvatar() {
    if (!this.currentCompiled?.rootGroup) return;
    const box = new THREE.Box3().setFromObject(this.currentCompiled.rootGroup);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1.0);

    this.controls.target.set(center.x, center.y, center.z);
    this.camera.position.set(center.x + maxDim * 0.72, center.y + maxDim * 0.22, center.z + maxDim * 1.55);
    this.controls.update();
  }

  setShowSkeleton(flag) {
    this.showSkeleton = Boolean(flag);
    if (this.skeletonHelper) this.skeletonHelper.visible = this.showSkeleton;
    for (const dot of this.jointMarkers) {
      dot.visible = this.showSkeleton;
    }
  }

  setWireframe(flag) {
    this.showWireframe = Boolean(flag);
    if (!this.currentCompiled?.rootGroup) return;
    this.currentCompiled.rootGroup.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) m.wireframe = this.showWireframe;
      }
    });
  }

  setAutoRotate(flag) {
    this.autoRotate = Boolean(flag);
    this.controls.autoRotate = this.autoRotate;
    this.controls.autoRotateSpeed = 2.4;
  }

  setPoseMode(mode) {
    this.poseMode = mode;
    if (mode === 'rest') {
      this.manualAngles.clear();
      this._resetBonesToRest();
    }
  }

  setBoneEuler(boneIndex, axis, radians) {
    this.poseMode = 'manual';
    const cur = this.manualAngles.get(boneIndex) || { x: 0, y: 0, z: 0 };
    cur[axis] = radians;
    this.manualAngles.set(boneIndex, cur);
  }

  resetManualPose() {
    this.manualAngles.clear();
    this.poseMode = 'rest';
    this._resetBonesToRest();
  }

  _resetBonesToRest() {
    const bones = this.currentCompiled?.bones;
    if (!bones) return;
    for (const bone of bones) {
      bone.rotation.set(0, 0, 0);
    }
    this.currentCompiled.rootGroup.updateMatrixWorld(true);
  }

  _applyProceduralPose(t) {
    const bones = this.currentCompiled?.bones;
    if (!bones || bones.length < 7) return;

    if (this.poseMode === 'manual') {
      for (let i = 0; i < bones.length; i++) {
        const rot = this.manualAngles.get(i);
        if (rot) bones[i].rotation.set(rot.x, rot.y, rot.z);
        else bones[i].rotation.set(0, 0, 0);
      }
      return;
    }

    for (const b of bones) b.rotation.set(0, 0, 0);

    if (this.poseMode === 'rest') {
      return;
    }

    // 7-bone R6 Rig Animation
    if (bones.length < 16) {
      if (this.poseMode === 'idle') {
        const s = Math.sin(t * 2.1);
        bones[1].rotation.x = s * 0.03; // Torso
        bones[2].rotation.y = Math.sin(t * 0.9) * 0.14; // Head
        bones[3].rotation.z = 0.08 + s * 0.03; // LeftArm
        bones[4].rotation.z = -0.08 - s * 0.03; // RightArm
      } else if (this.poseMode === 'walk') {
        const swing = Math.sin(t * 5.2);
        bones[1].rotation.y = -swing * 0.08;
        bones[2].rotation.y = swing * 0.06;
        bones[3].rotation.x = swing * 0.55;
        bones[4].rotation.x = -swing * 0.55;
        bones[5].rotation.x = -swing * 0.55;
        bones[6].rotation.x = swing * 0.55;
      } else if (this.poseMode === 'wave') {
        const wave = Math.sin(t * 6.0);
        bones[1].rotation.z = -0.06;
        bones[2].rotation.z = 0.05;
        bones[4].rotation.z = -2.55 + wave * 0.35;
        bones[4].rotation.x = -0.2;
        bones[3].rotation.z = 0.1;
      } else if (this.poseMode === 'action') {
        bones[1].rotation.y = 0.25;
        bones[2].rotation.y = -0.2;
        bones[3].rotation.z = 0.45;
        bones[3].rotation.x = -0.45;
        bones[4].rotation.z = -0.85;
        bones[4].rotation.x = -0.9;
        bones[5].rotation.x = -0.45;
        bones[6].rotation.x = 0.45;
      }
      return;
    }

    if (this.poseMode === 'idle') {
      const s = Math.sin(t * 2.1);
      bones[2].rotation.x = s * 0.035; // UpperTorso breathe
      bones[3].rotation.y = Math.sin(t * 0.9) * 0.12; // Head look
      bones[4].rotation.z = 0.08 + s * 0.03; // LeftUpperArm
      bones[7].rotation.z = -0.08 - s * 0.03; // RightUpperArm
      bones[5].rotation.x = -0.14; // LeftLowerArm
      bones[8].rotation.x = -0.14; // RightLowerArm
    } else if (this.poseMode === 'walk') {
      const cyc = t * 5.2;
      const swing = Math.sin(cyc);
      const stride = 0.55;
      bones[1].rotation.y = swing * 0.08;
      bones[2].rotation.y = -swing * 0.14;
      bones[2].rotation.x = 0.06;
      bones[3].rotation.y = swing * 0.05;

      // Legs
      bones[10].rotation.x = -swing * stride; // LeftUpperLeg
      bones[11].rotation.x = Math.max(0, swing) * 0.72 + 0.08; // LeftLowerLeg knee
      bones[13].rotation.x = swing * stride; // RightUpperLeg
      bones[14].rotation.x = Math.max(0, -swing) * 0.72 + 0.08; // RightLowerLeg knee

      // Arms counter-swing
      bones[4].rotation.x = swing * 0.45;
      bones[5].rotation.x = -0.35 - Math.max(0, -swing) * 0.25;
      bones[7].rotation.x = -swing * 0.45;
      bones[8].rotation.x = -0.35 - Math.max(0, swing) * 0.25;
    } else if (this.poseMode === 'wave') {
      const wave = Math.sin(t * 6.0);
      bones[2].rotation.z = -0.08;
      bones[3].rotation.z = 0.06;
      bones[3].rotation.y = -0.14;
      // Raise Right Arm & wave LowerArm/Hand
      bones[7].rotation.z = -2.35;
      bones[7].rotation.x = -0.25;
      bones[8].rotation.z = -0.45 + wave * 0.35;
      bones[9].rotation.z = wave * 0.25;
      bones[4].rotation.z = 0.12;
      bones[5].rotation.x = -0.2;
    } else if (this.poseMode === 'action') {
      bones[1].rotation.y = -0.35;
      bones[2].rotation.y = 0.42;
      bones[2].rotation.x = 0.14;
      bones[3].rotation.y = -0.18;
      bones[4].rotation.z = 0.45;
      bones[4].rotation.x = -0.45;
      bones[5].rotation.x = -0.85;
      bones[7].rotation.z = -0.75;
      bones[7].rotation.x = -0.75;
      bones[8].rotation.x = -0.65;
      bones[10].rotation.x = -0.42;
      bones[11].rotation.x = 0.55;
      bones[13].rotation.x = 0.35;
      bones[14].rotation.x = 0.22;
    }
  }

  _handleResize() {
    const w = Math.max(this.container.clientWidth || 1, 1);
    const h = Math.max(this.container.clientHeight || 1, 1);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  _animate() {
    requestAnimationFrame(() => this._animate());
    const t = this.clock.getElapsedTime();
    if (this.currentCompiled) {
      this._applyProceduralPose(t);
      if (this.skeletonHelper && this.skeletonHelper.visible) {
        this.skeletonHelper.updateMatrixWorld(true);
      }
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

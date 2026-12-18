import * as THREE from 'three';
import { BAY_SHORELINE_X, BLOCK_STRIDE } from './Terrain';

/**
 * Volumetric Atmosphere System:
 * - Procedural FBM Raymarched Coastal San Francisco Cloud Canopy with Mie silver-lining scattering
 * - Volumetric Crepuscular God-Ray light shafts streaming between downtown skyscrapers
 * - Low-lying San Francisco Bay coastal fog banks drifting near the Golden Gate
 * - Dynamic Wind vector & optional Rainstorm sheet-lightning flash
 */
export class VolumetricAtmosphere {
  public readonly group = new THREE.Group();
  public readonly wind = new THREE.Vector2(1.4, -0.6);
  public lightningFlash = 0;

  private cloudMat: THREE.ShaderMaterial;
  private shaftMat: THREE.ShaderMaterial;
  private shaftsGroup = new THREE.Group();
  private fogBanks: THREE.Mesh[] = [];
  private lightningCooldown = 5.0;

  constructor() {
    // 1. Volumetric Raymarched Cloud Sky Canopy
    const cloudGeo = new THREE.SphereGeometry(1050, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.48);
    this.cloudMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(-0.6, 0.25, -0.5).normalize() },
        uSunColor: { value: new THREE.Color(0xffc98b) },
        uCloudBase: { value: new THREE.Color(0x9fb0c2) },
        uCloudLit: { value: new THREE.Color(0xfff1dc) },
        uCoverage: { value: 0.48 },
        uLightning: { value: 0.0 },
        uMieStrength: { value: 0.28 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uCloudBase;
        uniform vec3 uCloudLit;
        uniform float uCoverage;
        uniform float uLightning;
        uniform float uMieStrength;
        varying vec3 vWorldDir;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.54;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 3; i++) {
            v += a * noise(p);
            p = rot * p * 2.06 + vec2(1.7, 9.2);
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          if (dir.y < 0.03) discard;

          // Project ray onto curved high-altitude cloud plane
          vec2 uv = dir.xz / (dir.y + 0.16) * 1.45;
          vec2 drift = vec2(uTime * 0.018, -uTime * 0.009);

          float d1 = fbm(uv + drift);
          float d2 = noise(uv * 3.1 - drift * 1.5 + d1 * 0.9);
          float density = smoothstep(1.0 - uCoverage, 1.0 - uCoverage + 0.36, d1 * 0.76 + d2 * 0.28);

          // Fade cleanly near horizon for seamless aerial perspective
          float horizonFade = smoothstep(0.04, 0.24, dir.y);
          float alpha = density * horizonFade * 0.62;
          if (alpha < 0.01) discard;

          // Restrained natural Mie silver-lining scattering (never blinds around sun or moon!)
          vec2 sunStep = uSunDir.xz * 0.18;
          float shadowSample = noise(uv * 2.0 + drift * 2.0 + sunStep * 2.0);
          float selfShadow = clamp(1.0 - (shadowSample - d1) * 1.4, 0.32, 1.0);
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float mieHalo = (pow(sunDot, 9.0) * 0.22 + pow(sunDot, 36.0) * 0.16) * uMieStrength;

          vec3 col = mix(uCloudBase, uCloudLit, selfShadow * 0.74 + 0.16);
          col += uSunColor * mieHalo * (1.0 - density * 0.55);
          col += vec3(0.55, 0.68, 0.85) * uLightning * 0.65;

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const cloudDome = new THREE.Mesh(cloudGeo, this.cloudMat);
    cloudDome.frustumCulled = false;
    this.group.add(cloudDome);

    // 2. Subtle Volumetric Crepuscular God-Ray Light Shafts between SF Skyscrapers
    this.shaftMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(0xffd294) },
        uOpacity: { value: 0.032 },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          float edgeX = sin(vUv.x * 3.14159265);
          float edgeY = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.15, vUv.y);
          float dust = 0.82 + 0.18 * sin(vUv.x * 14.0 + uTime * 0.7) * cos(vUv.y * 8.0 - uTime * 0.4);
          float a = edgeX * edgeX * edgeY * uOpacity * dust;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });

    const shaftGeo = new THREE.PlaneGeometry(28, 128);
    const shaftCoords: Array<[number, number]> = [
      [2 * BLOCK_STRIDE, 0],
      [2 * BLOCK_STRIDE, -1 * BLOCK_STRIDE],
      [1 * BLOCK_STRIDE, 0],
      [0, -1 * BLOCK_STRIDE],
      [3 * BLOCK_STRIDE, 0],
    ];
    for (const [sx, sz] of shaftCoords) {
      const m = new THREE.Mesh(shaftGeo, this.shaftMat);
      m.position.set(sx, 50, sz);
      this.shaftsGroup.add(m);
    }
    this.group.add(this.shaftsGroup);

    // 3. Coastal San Francisco Bay Mist / Marine Fog Ribbons
    const mistCanvas = document.createElement('canvas');
    mistCanvas.width = 256;
    mistCanvas.height = 128;
    const mctx = mistCanvas.getContext('2d')!;
    const mg = mctx.createRadialGradient(128, 64, 10, 128, 64, 120);
    mg.addColorStop(0, 'rgba(226, 234, 242, 0.34)');
    mg.addColorStop(0.6, 'rgba(210, 222, 235, 0.14)');
    mg.addColorStop(1, 'rgba(200, 214, 228, 0)');
    mctx.fillStyle = mg;
    mctx.fillRect(0, 0, 256, 128);
    const mistTex = new THREE.CanvasTexture(mistCanvas);

    const mistMat = new THREE.MeshBasicMaterial({
      map: mistTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    const mistGeo = new THREE.PlaneGeometry(260, 72);
    for (let i = 0; i < 6; i++) {
      const bank = new THREE.Mesh(mistGeo, mistMat);
      bank.position.set(
        BAY_SHORELINE_X + 75 + (i % 3) * 85,
        16 + (i % 2) * 14,
        -380 + i * 145
      );
      bank.rotation.y = -Math.PI * 0.42;
      this.fogBanks.push(bank);
      this.group.add(bank);
    }
  }

  public update(
    dt: number,
    time: number,
    cameraPos: THREE.Vector3,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    tod: 'golden' | 'noon' | 'dusk' | 'night',
    weather: 'clear' | 'foggy' | 'rain',
    godRaysEnabled: boolean
  ): void {
    // Keep cloud dome centered on camera horizontally
    this.group.children[0].position.set(cameraPos.x, 0, cameraPos.z);

    this.cloudMat.uniforms['uTime'].value = time;
    this.cloudMat.uniforms['uSunDir'].value.copy(sunDir);
    this.cloudMat.uniforms['uSunColor'].value.copy(sunColor);

    const coverage = weather === 'rain' ? 0.78 : weather === 'foggy' ? 0.66 : 0.44;
    this.cloudMat.uniforms['uCoverage'].value = THREE.MathUtils.lerp(
      this.cloudMat.uniforms['uCoverage'].value,
      coverage,
      Math.min(1, dt * 2)
    );

    if (tod === 'night') {
      this.cloudMat.uniforms['uCloudBase'].value.setHex(0x131c2b);
      this.cloudMat.uniforms['uCloudLit'].value.setHex(0x283a58);
      this.cloudMat.uniforms['uMieStrength'].value = 0.06;
    } else if (tod === 'dusk') {
      this.cloudMat.uniforms['uCloudBase'].value.setHex(0x4b425c);
      this.cloudMat.uniforms['uCloudLit'].value.setHex(0xd68964);
      this.cloudMat.uniforms['uMieStrength'].value = 0.30;
    } else if (tod === 'golden') {
      this.cloudMat.uniforms['uCloudBase'].value.setHex(0x7c8696);
      this.cloudMat.uniforms['uCloudLit'].value.setHex(0xebd2b0);
      this.cloudMat.uniforms['uMieStrength'].value = 0.28;
    } else {
      this.cloudMat.uniforms['uCloudBase'].value.setHex(0x9fb2c7);
      this.cloudMat.uniforms['uCloudLit'].value.setHex(0xedf2f7);
      this.cloudMat.uniforms['uMieStrength'].value = 0.22;
    }

    // Storm sheet lightning flash in rain
    if (weather === 'rain') {
      this.lightningCooldown -= dt;
      if (this.lightningCooldown <= 0) {
        this.lightningFlash = 0.65;
        this.lightningCooldown = 6 + Math.random() * 10;
      }
    }
    this.lightningFlash = Math.max(0, this.lightningFlash - dt * 4.2);
    this.cloudMat.uniforms['uLightning'].value = this.lightningFlash;

    // Orient subtle Volumetric Crepuscular God-Ray Shafts toward sun
    const showShafts = godRaysEnabled && tod !== 'night' && weather !== 'rain';
    this.shaftsGroup.visible = showShafts;
    if (showShafts) {
      this.shaftMat.uniforms['uTime'].value = time;
      this.shaftMat.uniforms['uColor'].value.copy(sunColor);
      this.shaftMat.uniforms['uOpacity'].value =
        tod === 'golden' ? 0.032 : tod === 'dusk' ? 0.042 : 0.018;
      const tiltZ = -Math.atan2(sunDir.x, Math.max(0.25, sunDir.y)) * 0.45;
      const yaw = Math.atan2(cameraPos.x - 84, cameraPos.z);
      for (const child of this.shaftsGroup.children) {
        child.rotation.set(0, yaw * 0.25, tiltZ);
      }
    }

    // Drift coastal fog ribbons gently
    for (let i = 0; i < this.fogBanks.length; i++) {
      const b = this.fogBanks[i];
      b.position.z += dt * (2.8 + (i % 3) * 0.8);
      if (b.position.z > 460) b.position.z = -460;
      (b.material as THREE.MeshBasicMaterial).opacity =
        weather === 'foggy' ? 0.68 : weather === 'rain' ? 0.46 : 0.22;
    }
  }
}

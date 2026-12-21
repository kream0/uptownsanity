import * as THREE from 'three';
import { SpriteNodeMaterial } from 'three/webgpu';
import {
  Fn,
  instancedBufferAttribute,
  instancedDynamicBufferAttribute,
  texture,
  uv,
  vec4,
} from 'three/tsl';
import { getSurfaceHeight } from '../world/Terrain';

interface Particle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  sizeStart: number;
  sizeEnd: number;
  gravity: number;
  drag: number;
  bounce: boolean;
  color: THREE.Color;
}

/**
 * Pooled GPU-instanced Sprite particle system (Three.js r187 TSL WebGPU + WebGL2):
 * Uses instanced THREE.Sprite + SpriteNodeMaterial so particle sizes > 1px work natively
 * on both WebGPU (where point primitives are clamped to 1px) and WebGL2 fallback!
 * Drives HDR sparks, tire drift smoke, engine damage plumes/flames, hydrant water jets, and nitro exhaust.
 */
export class ParticleSystem {
  public readonly group = new THREE.Group();

  private readonly maxParticles = 900;
  private particles: Particle[] = [];
  private cursor = 0;
  private dirty = true;

  private positions: Float32Array;
  private colors: Float32Array;
  private sizes: Float32Array;
  private alphas: Float32Array;
  private rotations: Float32Array;

  private posAttr: THREE.InstancedBufferAttribute;
  private colorAttr: THREE.InstancedBufferAttribute;
  private sizeAttr: THREE.InstancedBufferAttribute;
  private alphaAttr: THREE.InstancedBufferAttribute;
  private rotAttr: THREE.InstancedBufferAttribute;

  // Skid mark decal ring buffer
  private readonly maxSkids = 260;
  private skidMesh: THREE.InstancedMesh;
  private skidCursor = 0;
  private skidDummy = new THREE.Object3D();

  // Leaking oil slick decal ring buffer ("that poor car is leaking all over the road!")
  private readonly maxOils = 120;
  private oilMesh: THREE.InstancedMesh;
  private oilCursor = 0;

  private static createVolumetricSmokeTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 128);
    // Multi-lobe turbulent smoke cloud with subtle golden-hour top-lighting & cool shadowed belly
    const puffs: Array<[number, number, number, string, string]> = [
      [64, 68, 44, 'rgba(195,202,212,0.45)', 'rgba(170,180,192,0)'],
      [48, 56, 36, 'rgba(248,242,232,0.52)', 'rgba(220,214,206,0)'],
      [80, 58, 34, 'rgba(255,248,236,0.50)', 'rgba(225,218,210,0)'],
      [62, 46, 32, 'rgba(255,250,242,0.58)', 'rgba(235,228,220,0)'],
      [52, 76, 30, 'rgba(175,182,194,0.42)', 'rgba(160,168,180,0)'],
      [76, 74, 28, 'rgba(185,190,200,0.40)', 'rgba(160,168,180,0)'],
    ];
    for (const [x, y, r, inner, outer] of puffs) {
      const g = ctx.createRadialGradient(x, y, r * 0.1, x, y, r);
      g.addColorStop(0, inner);
      g.addColorStop(0.55, inner.replace(/0\.\d+\)/, '0.22)'));
      g.addColorStop(1, outer);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  constructor() {
    this.positions = new Float32Array(this.maxParticles * 3);
    this.colors = new Float32Array(this.maxParticles * 3);
    this.sizes = new Float32Array(this.maxParticles);
    this.alphas = new Float32Array(this.maxParticles);
    this.rotations = new Float32Array(this.maxParticles);

    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 1,
        sizeStart: 1,
        sizeEnd: 2,
        gravity: 0,
        drag: 1,
        bounce: false,
        color: new THREE.Color(1, 1, 1),
      });
      this.positions[i * 3 + 1] = -9999;
      this.sizes[i] = 0;
      this.alphas[i] = 0;
      this.rotations[i] = Math.random() * Math.PI * 2;
    }

    this.posAttr = new THREE.InstancedBufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr = new THREE.InstancedBufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.InstancedBufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage);
    this.rotAttr = new THREE.InstancedBufferAttribute(this.rotations, 1);

    const aPos = instancedDynamicBufferAttribute<'vec3'>(this.posAttr, 'vec3');
    const aColor = instancedDynamicBufferAttribute<'vec3'>(this.colorAttr, 'vec3');
    const aSize = instancedDynamicBufferAttribute<'float'>(this.sizeAttr, 'float');
    const aAlpha = instancedDynamicBufferAttribute<'float'>(this.alphaAttr, 'float');
    const aRot = instancedBufferAttribute<'float'>(this.rotAttr, 'float');

    const spriteTex = ParticleSystem.createVolumetricSmokeTexture();

    const mat = new SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      alphaTest: 0.01,
      sizeAttenuation: true,
    });

    mat.positionNode = aPos;
    mat.scaleNode = aSize.mul(0.72);
    mat.rotationNode = aRot;
    mat.colorNode = Fn(() => {
      const tex = texture(spriteTex, uv());
      return vec4(tex.rgb.mul(aColor), tex.a.mul(aAlpha));
    })();

    const sprite = new THREE.Sprite(mat);
    sprite.count = this.maxParticles;
    sprite.frustumCulled = false;
    this.group.add(sprite);

    // Persistent pooled skid mark decals
    const skidGeo = new THREE.PlaneGeometry(0.32, 1.35);
    skidGeo.rotateX(-Math.PI / 2);
    const skidMat = new THREE.MeshBasicMaterial({
      color: 0x0f1114,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.skidMesh = new THREE.InstancedMesh(skidGeo, skidMat, this.maxSkids);
    this.skidMesh.frustumCulled = false;

    // Persistent glossy oil-slick decals
    const oilGeo = new THREE.CircleGeometry(0.75, 10);
    oilGeo.rotateX(-Math.PI / 2);
    const oilMat = new THREE.MeshStandardMaterial({
      color: 0x080a0f,
      roughness: 0.06,
      metalness: 0.72,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    this.oilMesh = new THREE.InstancedMesh(oilGeo, oilMat, this.maxOils);
    this.oilMesh.frustumCulled = false;

    this.skidDummy.position.set(0, -9999, 0);
    this.skidDummy.updateMatrix();
    for (let i = 0; i < this.maxSkids; i++) {
      this.skidMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    for (let i = 0; i < this.maxOils; i++) {
      this.oilMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    this.group.add(this.skidMesh, this.oilMesh);
  }

  private spawn(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    sizeStart: number,
    sizeEnd: number,
    color: THREE.Color,
    gravity: number,
    drag: number,
    bounce = false
  ): void {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxParticles;
    p.active = true;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.age = 0;
    p.life = life;
    p.sizeStart = sizeStart;
    p.sizeEnd = sizeEnd;
    p.color.copy(color);
    p.gravity = gravity;
    p.drag = drag;
    p.bounce = bounce;
    this.dirty = true;
  }

  public emitSparks(origin: THREE.Vector3, count: number, intensity = 1): void {
    const c = new THREE.Color();
    const v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (4 + Math.random() * 11) * intensity;
      v.set(Math.cos(a) * spd, 3 + Math.random() * 7 * intensity, Math.sin(a) * spd);
      // HDR values > 1.0 pop under AgX tone mapping
      c.setRGB(3.6, 1.8 + Math.random() * 1.4, 0.45);
      this.spawn(origin, v, 0.28 + Math.random() * 0.32, 0.35, 0.08, c, 24, 1.2, true);
    }
  }

  public emitTireSmoke(origin: THREE.Vector3, carVel: THREE.Vector3): void {
    const c = new THREE.Color(0.95, 0.91, 0.86);
    const v = new THREE.Vector3(
      carVel.x * 0.14 + (Math.random() - 0.5) * 2.2,
      1.05 + Math.random() * 1.45,
      carVel.z * 0.14 + (Math.random() - 0.5) * 2.2
    );
    this.spawn(origin, v, 0.68 + Math.random() * 0.42, 0.72, 3.25, c, -0.65, 2.0, false);
  }

  public emitDamagePlume(origin: THREE.Vector3, hpRatio: number): void {
    const v = new THREE.Vector3(
      (Math.random() - 0.5) * 1.6,
      2.2 + Math.random() * 2.1,
      (Math.random() - 0.5) * 1.6
    );
    const shade = THREE.MathUtils.lerp(0.1, 0.85, THREE.MathUtils.clamp(hpRatio / 0.7, 0, 1));
    const c = new THREE.Color(shade, shade, shade);
    this.spawn(origin, v, 0.85 + Math.random() * 0.45, 0.7, 3.2, c, -1.2, 1.5, false);

    // Flames & sparks when critically damaged (< 22% HP)
    if (hpRatio < 0.22 && Math.random() < 0.55) {
      const flame = new THREE.Color(3.2, 1.15, 0.18);
      v.set((Math.random() - 0.5) * 1.4, 2.6 + Math.random() * 2.5, (Math.random() - 0.5) * 1.4);
      this.spawn(origin, v, 0.28 + Math.random() * 0.2, 0.75, 0.15, flame, -2.0, 1.0, false);
    }
  }

  public emitWaterJet(origin: THREE.Vector3): void {
    const c = new THREE.Color(0.84, 0.96, 1.05);
    const v = new THREE.Vector3(
      (Math.random() - 0.5) * 2.2,
      11.5 + Math.random() * 4.5,
      (Math.random() - 0.5) * 2.2
    );
    this.spawn(origin, v, 0.95 + Math.random() * 0.35, 0.55, 2.1, c, 19, 0.5, false);
  }

  public emitNitroFlame(origin: THREE.Vector3, backDir: THREE.Vector3): void {
    const c = new THREE.Color(0.6, 1.9, 3.8);
    const v = backDir
      .clone()
      .multiplyScalar(7 + Math.random() * 5)
      .add(new THREE.Vector3((Math.random() - 0.5) * 0.8, Math.random() * 0.5, (Math.random() - 0.5) * 0.8));
    this.spawn(origin, v, 0.16, 0.52, 0.12, c, 0, 3.0, false);
  }

  public emitSplash(origin: THREE.Vector3): void {
    const c = new THREE.Color(0.86, 0.96, 1.0);
    const v = new THREE.Vector3();
    for (let i = 0; i < 36; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 3 + Math.random() * 9;
      v.set(Math.cos(a) * r, 7 + Math.random() * 10, Math.sin(a) * r);
      this.spawn(origin, v, 0.9 + Math.random() * 0.5, 0.9, 2.8, c, 22, 0.8, false);
    }
  }

  public stampSkidMark(x: number, z: number, yaw: number): void {
    const y = getSurfaceHeight(x, z) + 0.05;
    this.skidDummy.position.set(x, y, z);
    this.skidDummy.rotation.set(0, yaw, 0);
    this.skidDummy.scale.set(1, 1, 1);
    this.skidDummy.updateMatrix();
    this.skidMesh.setMatrixAt(this.skidCursor, this.skidDummy.matrix);
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.skidCursor = (this.skidCursor + 1) % this.maxSkids;
  }

  public stampOilSlick(x: number, z: number): void {
    const y = getSurfaceHeight(x, z) + 0.04;
    this.skidDummy.position.set(x, y, z);
    this.skidDummy.rotation.set(0, Math.random() * Math.PI * 2, 0);
    const sc = 0.7 + Math.random() * 0.85;
    this.skidDummy.scale.set(sc, 1, sc * (0.7 + Math.random() * 0.6));
    this.skidDummy.updateMatrix();
    this.oilMesh.setMatrixAt(this.oilCursor, this.skidDummy.matrix);
    this.oilMesh.instanceMatrix.needsUpdate = true;
    this.oilCursor = (this.oilCursor + 1) % this.maxOils;
  }

  public clearSkids(): void {
    this.skidDummy.position.set(0, -9999, 0);
    this.skidDummy.rotation.set(0, 0, 0);
    this.skidDummy.scale.set(1, 1, 1);
    this.skidDummy.updateMatrix();
    for (let i = 0; i < this.maxSkids; i++) {
      this.skidMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    for (let i = 0; i < this.maxOils; i++) {
      this.oilMesh.setMatrixAt(i, this.skidDummy.matrix);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.oilMesh.instanceMatrix.needsUpdate = true;
  }

  public update(dt: number): void {
    let anyActive = false;

    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.positions[i * 3 + 1] = -9999;
        this.sizes[i] = 0;
        this.alphas[i] = 0;
        this.dirty = true;
        continue;
      }

      anyActive = true;
      p.vel.y -= p.gravity * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);

      if (p.bounce) {
        const g = getSurfaceHeight(p.pos.x, p.pos.z) + 0.06;
        if (p.pos.y < g) {
          p.pos.y = g;
          p.vel.y = Math.abs(p.vel.y) * 0.45;
        }
      }

      const t = p.age / p.life;
      this.positions[i * 3] = p.pos.x;
      this.positions[i * 3 + 1] = p.pos.y;
      this.positions[i * 3 + 2] = p.pos.z;

      this.colors[i * 3] = p.color.r;
      this.colors[i * 3 + 1] = p.color.g;
      this.colors[i * 3 + 2] = p.color.b;

      this.sizes[i] = THREE.MathUtils.lerp(p.sizeStart, p.sizeEnd, t);
      this.alphas[i] = (1 - t) * (1 - t * 0.35) * 0.85;
    }

    if (anyActive || this.dirty) {
      this.posAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.sizeAttr.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
      this.dirty = anyActive;
    }
  }
}

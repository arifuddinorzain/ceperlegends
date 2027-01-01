import * as THREE from 'three';

interface Particle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  scale: number;
  color: THREE.Color;
  endColor: THREE.Color;
  gravity: number;
  stretchY: number;
}

export class ParticleSystem {
  private readonly maxParticles = 240;
  private scene: THREE.Scene;
  private mesh: THREE.InstancedMesh;
  private particles: Particle[] = [];
  private cursor = 0;
  private dummy = new THREE.Object3D();
  private workColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    const geo = new THREE.OctahedronGeometry(0.035, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.maxParticles);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;

    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 0.5,
        scale: 0,
        color: new THREE.Color(0xffffff),
        endColor: new THREE.Color(0xffffff),
        gravity: 18,
        stretchY: 1,
      });
      this.dummy.scale.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.mesh.setColorAt(i, new THREE.Color(0xffffff));
    }

    scene.add(this.mesh);
  }

  public getScene(): THREE.Scene {
    return this.scene;
  }

  public emitBurst(
    origin: { x: number; y: number; z: number },
    count: number,
    colorHex: number,
    speed: number,
    life = 0.42
  ): void {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.cursor];
      this.cursor = (this.cursor + 1) % this.maxParticles;

      const angle = Math.random() * Math.PI * 2;
      const up = 0.35 + Math.random() * 0.9;
      const spd = speed * (0.45 + Math.random() * 0.85);

      p.active = true;
      p.pos.set(origin.x, origin.y + 0.03, origin.z);
      p.vel.set(Math.cos(angle) * spd, up * spd * 0.85, Math.sin(angle) * spd);
      p.age = 0;
      p.life = life * (0.7 + Math.random() * 0.55);
      p.scale = 0.6 + Math.random() * 0.9;
      p.color.setHex(colorHex);
      p.endColor.setHex(colorHex);
      p.gravity = 18;
      p.stretchY = 1;
    }
  }

  /**
   * Emits a fierce buoyant dark flame shard that rises and darkens from crimson/ember
   * into obsidian charcoal smoke.
   */
  public emitDarkFlameWisp(
    origin: { x: number; y: number; z: number },
    driftVel = { x: 0, z: 0 },
    scale = 1.0
  ): void {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxParticles;

    const angle = Math.random() * Math.PI * 2;
    const rad = 0.14 + Math.random() * 0.22;

    p.active = true;
    p.pos.set(
      origin.x + Math.cos(angle) * rad,
      origin.y + 0.02 + Math.random() * 0.06,
      origin.z + Math.sin(angle) * rad
    );
    p.vel.set(
      driftVel.x * 0.15 + Math.cos(angle) * 0.38,
      1.05 + Math.random() * 1.15,
      driftVel.z * 0.15 + Math.sin(angle) * 0.38
    );
    p.age = 0;
    p.life = 0.32 + Math.random() * 0.26;
    p.scale = (0.75 + Math.random() * 0.85) * scale;
    // Start intense crimson / dark violet-orange, fade rapidly into dark obsidian black
    const palette = Math.random();
    if (palette < 0.45) {
      p.color.setHex(0xdc2626);
    } else if (palette < 0.78) {
      p.color.setHex(0x18091f);
    } else {
      p.color.setHex(0x9333ea);
    }
    p.endColor.setHex(0x08040b);
    p.gravity = -3.4; // Buoyant upward flame draft
    p.stretchY = 2.1;
  }

  /**
   * Erupts a menacing dark-fire shockwave on impact for Lagenda bottle caps.
   */
  public emitDarkFlameBurst(
    origin: { x: number; y: number; z: number },
    count: number,
    speed: number
  ): void {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.cursor];
      this.cursor = (this.cursor + 1) % this.maxParticles;

      const angle = Math.random() * Math.PI * 2;
      const spd = speed * (0.3 + Math.random() * 0.65);

      p.active = true;
      p.pos.set(origin.x, origin.y + 0.04, origin.z);
      p.vel.set(Math.cos(angle) * spd, 0.9 + Math.random() * 1.8, Math.sin(angle) * spd);
      p.age = 0;
      p.life = 0.38 + Math.random() * 0.28;
      p.scale = 1.05 + Math.random() * 1.0;
      p.color.setHex(i % 2 === 0 ? 0xef4444 : 0x1e0b2b);
      p.endColor.setHex(0x060309);
      p.gravity = -2.2;
      p.stretchY = 1.9;
    }
  }

  public update(dt: number): void {
    let anyChanged = false;
    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyChanged = true;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      p.vel.y -= p.gravity * dt;
      p.pos.addScaledVector(p.vel, dt);
      if (p.pos.y < 0.01 && p.gravity > 0) {
        p.pos.y = 0.01;
        p.vel.y *= -0.35;
        p.vel.x *= 0.7;
        p.vel.z *= 0.7;
      }

      const t = p.age / p.life;
      const s = p.scale * (1 - t);
      this.dummy.position.copy(p.pos);
      this.dummy.rotation.set(p.age * 8, p.age * 6, 0);
      this.dummy.scale.set(s, s * p.stretchY, s);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.workColor.copy(p.color).lerp(p.endColor, Math.min(1, t * 1.25));
      this.mesh.setColorAt(i, this.workColor);
    }

    if (anyChanged) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) {
        this.mesh.instanceColor.needsUpdate = true;
      }
    }
  }
}


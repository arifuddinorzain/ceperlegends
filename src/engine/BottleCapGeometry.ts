import * as THREE from 'three';

export const CAP_RADIUS = 0.34;
export const CAP_HEIGHT = 0.145;
export const CAP_CRIMP_COUNT = 21;

interface ProfilePoint {
  r: number;
  y: number;
  crimpStrength: number; // 0 on top flat, 1 at flared crimped skirt bottom
  uvZone: 'top' | 'skirt' | 'underside';
}

/**
 * Generates a realistic 21-tooth crown cork bottle cap BufferGeometry
 * centered around Y = 0 (bottom at -CAP_HEIGHT/2, top at +CAP_HEIGHT/2).
 */
export function createBottleCapGeometry(): {
  shell: THREE.BufferGeometry;
  liner: THREE.BufferGeometry;
} {
  const angularSegs = CAP_CRIMP_COUNT * 8; // 168 segments for crisp 21 crimps
  const halfH = CAP_HEIGHT * 0.5;
  const topR = CAP_RADIUS * 0.78;
  const midR = CAP_RADIUS * 0.87;
  const bottomOuterR = CAP_RADIUS * 0.96;
  const wallThick = 0.018;

  // Profile goes from center of top face -> shoulder -> crimped skirt -> rolled lip -> inner cavity -> inner center
  const profile: ProfilePoint[] = [
    { r: 0.0005, y: halfH - 0.004, crimpStrength: 0.0, uvZone: 'top' }, // subtle concave dish center
    { r: topR * 0.35, y: halfH - 0.002, crimpStrength: 0.0, uvZone: 'top' },
    { r: topR * 0.72, y: halfH + 0.001, crimpStrength: 0.0, uvZone: 'top' },
    { r: topR * 0.92, y: halfH, crimpStrength: 0.03, uvZone: 'top' }, // embossed edge ridge
    { r: topR, y: halfH - 0.006, crimpStrength: 0.15, uvZone: 'top' }, // shoulder start
    { r: midR, y: halfH - 0.032, crimpStrength: 0.52, uvZone: 'skirt' }, // upper skirt
    { r: CAP_RADIUS * 0.92, y: 0.0, crimpStrength: 0.85, uvZone: 'skirt' }, // mid skirt
    { r: bottomOuterR, y: -halfH + 0.015, crimpStrength: 1.0, uvZone: 'skirt' }, // flared crimp edge
    { r: bottomOuterR + 0.006, y: -halfH + 0.004, crimpStrength: 1.0, uvZone: 'skirt' }, // rolled lip outer
    { r: bottomOuterR - 0.006, y: -halfH, crimpStrength: 0.96, uvZone: 'underside' }, // rolled lip bottom
    { r: bottomOuterR - wallThick, y: -halfH + 0.008, crimpStrength: 0.88, uvZone: 'underside' }, // inner lip
    { r: midR - wallThick, y: halfH - 0.042, crimpStrength: 0.45, uvZone: 'underside' }, // inner skirt wall
    { r: topR - wallThick, y: halfH - 0.02, crimpStrength: 0.1, uvZone: 'underside' }, // inner ceiling corner
    { r: 0.0005, y: halfH - 0.022, crimpStrength: 0.0, uvZone: 'underside' }, // inner ceiling center
  ];

  const ringCount = profile.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let p = 0; p < ringCount; p++) {
    const pt = profile[p];
    for (let a = 0; a <= angularSegs; a++) {
      const uFrac = a / angularSegs;
      const theta = uFrac * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Fluted 21-tooth crimp modulation
      const crimpWave = Math.cos(theta * CAP_CRIMP_COUNT);
      const radialMod = pt.crimpStrength * 0.028 * crimpWave;
      // Subtle axial tooth wave along the bottom lip
      const verticalMod =
        pt.crimpStrength > 0.7 ? -0.006 * pt.crimpStrength * (1 - crimpWave) * 0.5 : 0;

      const r = Math.max(0, pt.r + radialMod);
      const x = r * cosT;
      const z = r * sinT;
      const y = pt.y + verticalMod;

      positions.push(x, y, z);

      if (pt.uvZone === 'top') {
        // Planar top projection centered at (0.5, 0.5)
        const scale = 0.47 / topR;
        uvs.push(0.5 + x * scale, 0.5 - z * scale);
      } else if (pt.uvZone === 'skirt') {
        // Outer rim band sampled near perimeter of texture so paint wraps nicely
        const ringU = (p - 4) / 4;
        const rimR = 0.465 + ringU * 0.03;
        uvs.push(0.5 + cosT * rimR, 0.5 - sinT * rimR);
      } else {
        // Underside bare tin/metal corner of texture
        uvs.push(0.03 + uFrac * 0.06, 0.03 + (p / ringCount) * 0.05);
      }
    }
  }

  const stride = angularSegs + 1;
  for (let p = 0; p < ringCount - 1; p++) {
    for (let a = 0; a < angularSegs; a++) {
      const i0 = p * stride + a;
      const i1 = i0 + 1;
      const i2 = (p + 1) * stride + a;
      const i3 = i2 + 1;

      // Winding order for outward normals (from top center outward, then down and inward)
      indices.push(i0, i1, i2);
      indices.push(i1, i3, i2);
    }
  }

  const shell = new THREE.BufferGeometry();
  shell.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  shell.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  shell.setIndex(indices);
  shell.computeVertexNormals();

  // Inner sealing liner disc (visible when cap flips upside-down)
  const liner = new THREE.CylinderGeometry(
    topR * 0.94,
    topR * 0.96,
    0.018,
    36,
    1,
    false
  );
  liner.translate(0, halfH - 0.032, 0);

  return { shell, liner };
}


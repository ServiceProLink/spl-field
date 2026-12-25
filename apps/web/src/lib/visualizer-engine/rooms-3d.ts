import * as THREE from "three";
import type { SampleRoomScene } from "@serviceprolink/shared";

export type BuiltRoom = {
  group: THREE.Group;
  floor: THREE.Mesh;
  stem: THREE.Mesh | null;
  eye: THREE.Vector3;
  lookAt: THREE.Vector3;
  envOrigin: THREE.Vector3;
  dispose: () => void;
};

function mat(color: number, extras: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.78, metalness: 0.04, ...extras });
}

function box(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  x: number,
  y: number,
  z: number,
  receive = true,
  cast = true,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  return mesh;
}

function addLights(
  scene: THREE.Group,
  opts: { hemiSky: number; hemiGround: number; sun: [number, number, number]; sunColor: number; lamps: [number, number, number][]; lampSize?: [number, number, number] },
): void {
  scene.add(new THREE.HemisphereLight(opts.hemiSky, opts.hemiGround, 0.78));
  const sun = new THREE.DirectionalLight(opts.sunColor, 1.22);
  sun.position.set(...opts.sun);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 0.4;
  sun.shadow.camera.far = 48;
  sun.shadow.camera.left = -14;
  sun.shadow.camera.right = 14;
  sun.shadow.camera.top = 14;
  sun.shadow.camera.bottom = -14;
  sun.shadow.bias = -0.00025;
  scene.add(sun);
  const size = opts.lampSize ?? [1.15, 0.05, 0.16];
  for (const [x, y, z] of opts.lamps) {
    const lamp = new THREE.PointLight(0xf7f3e8, 1.05, 16, 2);
    lamp.position.set(x, y, z);
    scene.add(lamp);
    scene.add(
      box(
        size[0],
        size[1],
        size[2],
        new THREE.MeshStandardMaterial({ color: 0xf8f5ec, emissive: 0xfff1cc, emissiveIntensity: 1.8, roughness: 0.28 }),
        x,
        y + 0.08,
        z,
        false,
        false,
      ),
    );
  }
}

function sectionalDoor(width: number, height: number, x: number, y: number, z: number): THREE.Group {
  const group = new THREE.Group();
  const frame = mat(0xd9dde2, { roughness: 0.5 });
  const panel = mat(0xffffff, { roughness: 0.32, metalness: 0.04 });
  const groove = mat(0xc5c9ce, { roughness: 0.55 });
  group.add(box(width + 0.16, height + 0.16, 0.08, frame, x, y, z, false, false));
  const rows = 4;
  const cols = 4;
  const ph = height / rows;
  const pw = width / cols;
  for (let r = 0; r < rows; r += 1) {
    const py = y - height / 2 + ph * (r + 0.5);
    group.add(box(width - 0.04, 0.035, 0.03, groove, x, py + ph / 2 - 0.02, z + 0.05, false, false));
    for (let c = 0; c < cols; c += 1) {
      const px = x - width / 2 + pw * (c + 0.5);
      group.add(box(pw - 0.08, ph - 0.1, 0.045, panel, px, py, z + 0.045, false, false));
    }
  }
  return group;
}

function rollupDoor(width: number, height: number, x: number, y: number, z: number): THREE.Group {
  const group = new THREE.Group();
  const frame = mat(0x4d555d, { metalness: 0.35, roughness: 0.4 });
  const slat = mat(0xb7bec6, { metalness: 0.28, roughness: 0.38 });
  group.add(box(width + 0.18, height + 0.12, 0.1, frame, x, y, z, false, false));
  const slats = 14;
  const sh = height / slats;
  for (let i = 0; i < slats; i += 1) {
    group.add(box(width - 0.08, sh - 0.015, 0.04, slat, x, y - height / 2 + sh * (i + 0.5), z + 0.06, false, false));
  }
  return group;
}

function makeFloor(width: number, depth: number): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(width, depth, 1, 1);
  geometry.rotateX(-Math.PI / 2);
  geometry.setAttribute("uv2", geometry.getAttribute("uv")!.clone());
  const mesh = new THREE.Mesh(geometry, new THREE.MeshPhysicalMaterial({ color: 0xffffff }));
  mesh.receiveShadow = true;
  mesh.name = "flake-floor";
  return mesh;
}

function makeAoTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / (size - 1);
      const v = y / (size - 1);
      const edge = Math.min(u, v, 1 - u, 1 - v);
      const ao = 0.58 + 0.42 * Math.min(1, edge * 8);
      data[y * size + x] = Math.round(ao * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  tex.needsUpdate = true;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function disposeGroup(group: THREE.Group, materials: THREE.Material[]): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
  });
  for (const material of materials) material.dispose();
}

export function buildProceduralRoom(sceneId: SampleRoomScene): BuiltRoom {
  const group = new THREE.Group();
  const disposables: THREE.Material[] = [];
  const track = <T extends THREE.Material>(material: T): T => {
    disposables.push(material);
    return material;
  };

  if (sceneId === "warehouse") {
    const width = 18;
    const depth = 22;
    const height = 8.2;
    const floor = makeFloor(width, depth);
    group.add(floor);
    const wall = track(mat(0xc9ced3, { roughness: 0.88 }));
    const steel = track(mat(0x6a7178, { roughness: 0.38, metalness: 0.62 }));
    const dark = track(mat(0x2c3138, { roughness: 0.7 }));
    group.add(box(width, height, 0.18, wall, 0, height / 2, -depth / 2));
    group.add(box(width, height, 0.18, wall, 0, height / 2, depth / 2));
    group.add(box(0.18, height, depth, wall, -width / 2, height / 2, 0));
    group.add(box(0.18, height, depth, wall, width / 2, height / 2, 0));
    group.add(box(width, 0.16, depth, track(mat(0xb4bac0, { roughness: 0.7 })), 0, height, 0, true, false));
    for (const x of [-6.2, 0, 6.2]) {
      for (const z of [-4.2, 5.1]) {
        group.add(box(0.28, height, 0.28, steel, x, height / 2, z));
        group.add(box(0.72, 0.12, 0.72, steel, x, 0.06, z, true, false));
        group.add(box(1.6, 0.16, 0.22, steel, x, height - 0.2, z, false, false));
      }
    }
    group.add(rollupDoor(4.4, 4.6, -5.2, 2.3, -depth / 2 + 0.14));
    group.add(rollupDoor(4.4, 4.6, 5.2, 2.3, -depth / 2 + 0.14));
    for (const x of [-6.4, -2.1, 2.1, 6.4]) {
      group.add(box(2.6, 1.05, 0.08, track(mat(0xa9cce4, { emissive: 0x8eb6d4, emissiveIntensity: 0.7, roughness: 0.16 })), x, height - 1.35, -depth / 2 + 0.12, false, false));
      group.add(box(2.7, 0.08, 0.1, steel, x, height - 0.78, -depth / 2 + 0.14, false, false));
    }
    group.add(box(width - 0.4, 0.22, 0.22, dark, 0, 0.11, -depth / 2 + 0.2));
    addLights(group, {
      hemiSky: 0xdde6ef,
      hemiGround: 0x6a6e72,
      sun: [4, 10, 6],
      sunColor: 0xfff4e4,
      lamps: [
        [-5, height - 0.45, -4],
        [0, height - 0.45, -4],
        [5, height - 0.45, -4],
        [-5, height - 0.45, 4],
        [0, height - 0.45, 4],
        [5, height - 0.45, 4],
      ],
      lampSize: [1.4, 0.08, 0.28],
    });
    return {
      group,
      floor,
      stem: null,
      eye: new THREE.Vector3(0, 1.55, 8.4),
      lookAt: new THREE.Vector3(0, 1.35, -2),
      envOrigin: new THREE.Vector3(0, 1.28, 3.2),
      dispose: () => disposeGroup(group, disposables),
    };
  }

  if (sceneId === "hangar") {
    const width = 24;
    const depth = 20;
    const height = 9.4;
    const floor = makeFloor(width, depth);
    group.add(floor);
    const wall = track(mat(0xd8d4cc, { roughness: 0.82 }));
    const steel = track(mat(0x5c646c, { metalness: 0.55, roughness: 0.34 }));
    group.add(box(width, height, 0.2, wall, 0, height / 2, depth / 2));
    group.add(box(0.2, height, depth, wall, -width / 2, height / 2, 0));
    group.add(box(0.2, height, depth, wall, width / 2, height / 2, 0));
    group.add(box(width, 0.18, depth, track(mat(0xc8c4bc)), 0, height, 0, true, false));
    group.add(box(width, height, 0.2, wall, 0, height / 2, -depth / 2));
    group.add(box(width - 2.2, height - 1.6, 0.1, track(mat(0x9aa3ab, { metalness: 0.48, roughness: 0.28 })), 0, (height - 1.6) / 2 + 0.1, -depth / 2 + 0.18));
    for (const x of [-8.4, -2.8, 2.8, 8.4]) {
      group.add(box(3.8, 0.08, 2.4, track(mat(0xc5e0f2, { emissive: 0xb7d6ea, emissiveIntensity: 0.95, roughness: 0.14 })), x, height - 0.12, 0, false, false));
      group.add(box(0.12, 0.5, 2.5, steel, x - 1.9, height - 0.35, 0, false, false));
      group.add(box(0.12, 0.5, 2.5, steel, x + 1.9, height - 0.35, 0, false, false));
    }
    for (const z of [-6, 0, 6]) {
      group.add(box(width - 0.6, 0.18, 0.18, steel, 0, height - 0.28, z, false, false));
    }
    group.add(box(0.42, height, 0.42, steel, -10.2, height / 2, -6.2));
    group.add(box(0.42, height, 0.42, steel, 10.2, height / 2, -6.2));
    addLights(group, {
      hemiSky: 0xe7eef6,
      hemiGround: 0x6d675c,
      sun: [-3, 11, 8],
      sunColor: 0xfff1d8,
      lamps: [
        [-6, height - 0.55, -3],
        [0, height - 0.55, -3],
        [6, height - 0.55, -3],
        [-6, height - 0.55, 4],
        [6, height - 0.55, 4],
      ],
      lampSize: [1.6, 0.07, 0.24],
    });
    return {
      group,
      floor,
      stem: null,
      eye: new THREE.Vector3(0.15, 1.55, 7.4),
      lookAt: new THREE.Vector3(0, 3.1, -5.2),
      envOrigin: new THREE.Vector3(0, 1.28, 1.6),
      dispose: () => disposeGroup(group, disposables),
    };
  }

  const width = 6.4;
  const depth = 6.3;
  const height = 2.85;
  const floor = makeFloor(width, depth);
  group.add(floor);
  const drywall = track(mat(0xf3f1eb, { roughness: 0.92 }));
  const stemMat = track(mat(0x2f343a, { roughness: 0.68 }));
  const trim = track(mat(0x24282d, { roughness: 0.55 }));
  const wood = track(mat(0x8a6844, { roughness: 0.62 }));
  const woodDark = track(mat(0x5c4630, { roughness: 0.7 }));
  group.add(box(width, height, 0.12, drywall, 0, height / 2, -depth / 2));
  group.add(box(width, height, 0.12, drywall, 0, height / 2, depth / 2));
  group.add(box(0.12, height, depth, drywall, -width / 2, height / 2, 0));
  group.add(box(0.12, height, depth, drywall, width / 2, height / 2, 0));
  group.add(box(width, 0.1, depth, track(mat(0xf4f2ec)), 0, height, 0, true, false));
  const stem = box(width - 0.16, 0.18, 0.05, stemMat, 0, 0.09, -depth / 2 + 0.09);
  group.add(stem);
  group.add(box(0.05, 0.18, depth - 0.16, stemMat, -width / 2 + 0.09, 0.09, 0));
  group.add(box(0.05, 0.18, depth - 0.16, stemMat, width / 2 - 0.09, 0.09, 0));
  group.add(box(width - 0.16, 0.18, 0.05, stemMat, 0, 0.09, depth / 2 - 0.09));
  group.add(box(width, 0.04, 0.04, trim, 0, 0.19, -depth / 2 + 0.09, false, false));
  group.add(sectionalDoor(4.7, 2.18, 0, 1.14, -depth / 2 + 0.1));
  group.add(box(1.05, 1.22, 0.05, track(mat(0xd8dee4, { roughness: 0.45 })), -width / 2 + 0.08, 1.58, 0.35, false, false));
  group.add(box(0.88, 1.04, 0.03, track(mat(0xb9d7ee, { emissive: 0x9ec8e4, emissiveIntensity: 0.85, roughness: 0.12 })), -width / 2 + 0.1, 1.58, 0.38, false, false));
  group.add(box(1.7, 0.07, 0.72, wood, width / 2 - 1.05, 0.9, -1.35));
  group.add(box(0.08, 0.86, 0.08, woodDark, width / 2 - 1.78, 0.43, -1.08));
  group.add(box(0.08, 0.86, 0.08, woodDark, width / 2 - 0.32, 0.43, -1.08));
  group.add(box(0.08, 0.86, 0.08, woodDark, width / 2 - 1.78, 0.43, -1.62));
  group.add(box(0.08, 0.86, 0.08, woodDark, width / 2 - 0.32, 0.43, -1.62));
  group.add(box(1.7, 0.9, 0.05, woodDark, width / 2 - 1.05, 1.42, -1.72));
  group.add(box(0.72, 1.22, 0.52, track(mat(0xc5c9ce, { metalness: 0.18, roughness: 0.42 })), width / 2 - 0.52, 0.61, 0.55));
  group.add(box(0.68, 0.08, 0.48, track(mat(0x2f353c, { metalness: 0.3, roughness: 0.4 })), width / 2 - 0.52, 1.24, 0.55, false, false));
  group.add(box(0.78, 1.35, 0.42, track(mat(0x3a4652, { metalness: 0.28, roughness: 0.4 })), width / 2 - 0.55, 0.68, 1.55));
  group.add(box(0.7, 0.04, 0.38, track(mat(0xd7b15a, { metalness: 0.2, roughness: 0.45 })), width / 2 - 0.55, 0.92, 1.55, false, false));
  group.add(box(0.62, 0.78, 0.38, track(mat(0xd5d8db)), -width / 2 + 0.52, 0.39, -1.85));
  addLights(group, {
    hemiSky: 0xfffaf2,
    hemiGround: 0x8a847a,
    sun: [-3.4, 3.2, 0.8],
    sunColor: 0xfff6e8,
    lamps: [
      [-1.5, height - 0.16, -0.35],
      [1.5, height - 0.16, -0.35],
      [0, height - 0.16, 1.35],
    ],
    lampSize: [1.35, 0.045, 0.14],
  });

  return {
    group,
    floor,
    stem,
    eye: new THREE.Vector3(0.12, 1.55, 2.42),
    lookAt: new THREE.Vector3(0, 1.18, -1.55),
    envOrigin: new THREE.Vector3(0, 1.22, 0.35),
    dispose: () => disposeGroup(group, disposables),
  };
}

export { makeAoTexture };

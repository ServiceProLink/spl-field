import * as THREE from "three";
import type { FloorQuad } from "@serviceprolink/shared";

export type FittedPhotoCamera = {
  camera: THREE.PerspectiveCamera;
  floorWidth: number;
  floorDepth: number;
};

function projectError(camera: THREE.PerspectiveCamera, world: THREE.Vector3[], image: [number, number][], width: number, height: number): number {
  let err = 0;
  for (let i = 0; i < 4; i += 1) {
    const p = world[i]!.clone().project(camera);
    const x = (p.x * 0.5 + 0.5) * width;
    const y = (1 - (p.y * 0.5 + 0.5)) * height;
    err += (x - image[i]![0]) ** 2 + (y - image[i]![1]) ** 2;
  }
  return err;
}

/** Fit a perspective camera so a floor rectangle projects onto the photo quad. */
export function fitCameraToFloorQuad(quad: FloorQuad, imageWidth: number, imageHeight: number): FittedPhotoCamera {
  const floorWidth = Math.max(1.2, quad.worldInches.width * 0.0254);
  const floorDepth = Math.max(1.2, quad.worldInches.depth * 0.0254);
  const world = [
    new THREE.Vector3(-floorWidth / 2, 0, -floorDepth / 2),
    new THREE.Vector3(floorWidth / 2, 0, -floorDepth / 2),
    new THREE.Vector3(floorWidth / 2, 0, floorDepth / 2),
    new THREE.Vector3(-floorWidth / 2, 0, floorDepth / 2),
  ];
  const image = quad.quadImage;
  const camera = new THREE.PerspectiveCamera(52, imageWidth / imageHeight, 0.05, 80);
  const state = { x: 0, y: 1.55, z: floorDepth * 0.72, yaw: 0, pitch: -0.42, fov: 52 };

  const apply = () => {
    camera.fov = state.fov;
    camera.aspect = imageWidth / imageHeight;
    camera.position.set(state.x, state.y, state.z);
    camera.rotation.set(state.pitch, state.yaw, 0, "YXZ");
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  };

  apply();
  let best = projectError(camera, world, image, imageWidth, imageHeight);
  const keys: (keyof typeof state)[] = ["x", "y", "z", "yaw", "pitch", "fov"];
  let step = 0.18;
  for (let iter = 0; iter < 90; iter += 1) {
    let improved = false;
    for (const key of keys) {
      for (const dir of [-1, 1]) {
        const prev = state[key];
        state[key] = prev + dir * step * (key === "fov" ? 8 : 1);
        if (key === "y") state.y = Math.max(0.6, Math.min(3.2, state.y));
        if (key === "fov") state.fov = Math.max(28, Math.min(80, state.fov));
        apply();
        const err = projectError(camera, world, image, imageWidth, imageHeight);
        if (err < best) {
          best = err;
          improved = true;
        } else {
          state[key] = prev;
        }
      }
    }
    apply();
    if (!improved) step *= 0.55;
    if (step < 0.002) break;
  }
  apply();
  return { camera, floorWidth, floorDepth };
}

export function applyViewOffset(
  camera: THREE.PerspectiveCamera,
  fullWidth: number,
  fullHeight: number,
  zoom: number,
  panX: number,
  panY: number,
): { u0: number; v0: number; u1: number; v1: number } {
  const z = Math.max(1, Math.min(2, zoom));
  const viewW = fullWidth / z;
  const viewH = fullHeight / z;
  const maxX = fullWidth - viewW;
  const maxY = fullHeight - viewH;
  const x = Math.max(0, Math.min(maxX, (fullWidth - viewW) / 2 + panX));
  const y = Math.max(0, Math.min(maxY, (fullHeight - viewH) / 2 + panY));
  camera.setViewOffset(fullWidth, fullHeight, x, y, viewW, viewH);
  return { u0: x / fullWidth, v0: y / fullHeight, u1: (x + viewW) / fullWidth, v1: (y + viewH) / fullHeight };
}

export function photoContainRect(
  cssWidth: number,
  cssHeight: number,
  photoWidth: number,
  photoHeight: number,
): { x: number; y: number; w: number; h: number } {
  const photoAspect = photoWidth / Math.max(1, photoHeight);
  const canvasAspect = cssWidth / Math.max(1, cssHeight);
  if (photoAspect > canvasAspect) {
    const w = cssWidth;
    const h = w / photoAspect;
    return { x: 0, y: (cssHeight - h) / 2, w, h };
  }
  const h = cssHeight;
  const w = h * photoAspect;
  return { x: (cssWidth - w) / 2, y: 0, w, h };
}

export function canvasPointToPhoto(
  cssX: number,
  cssY: number,
  box: { x: number; y: number; w: number; h: number },
  view: { x: number; y: number; viewW: number; viewH: number },
): { x: number; y: number } {
  const u = (cssX - box.x) / Math.max(1, box.w);
  const v = (cssY - box.y) / Math.max(1, box.h);
  return { x: view.x + u * view.viewW, y: view.y + v * view.viewH };
}

export function photoViewWindow(
  fullWidth: number,
  fullHeight: number,
  zoom: number,
  panX: number,
  panY: number,
): { u0: number; v0: number; u1: number; v1: number; x: number; y: number; viewW: number; viewH: number } {
  const z = Math.max(1, Math.min(2, zoom));
  const viewW = fullWidth / z;
  const viewH = fullHeight / z;
  const maxX = fullWidth - viewW;
  const maxY = fullHeight - viewH;
  const x = Math.max(0, Math.min(maxX, (fullWidth - viewW) / 2 + panX));
  const y = Math.max(0, Math.min(maxY, (fullHeight - viewH) / 2 + panY));
  return { u0: x / fullWidth, v0: y / fullHeight, u1: (x + viewW) / fullWidth, v1: (y + viewH) / fullHeight, x, y, viewW, viewH };
}

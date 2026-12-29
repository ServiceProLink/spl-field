import * as THREE from "three";
import type { FloorQuad, SampleRoom } from "@serviceprolink/shared";
import { canvasPointToPhoto, fitCameraToFloorQuad, photoContainRect, photoViewWindow } from "./camera-fit";
import { FLAKE_TILE_INCHES } from "./flake-tile";
import { createFloorShaderMaterial } from "./floor-material";
import { extractPhotoMaps, floatToRgba, PHOTO_FRESNEL_SCALE, PHOTO_ROUGHNESS, rasterMaskFromRgba, type PhotoMaps } from "./photo-maps";
import { canvasToPng, stampBrandedFooter, type SnapshotBrand } from "./snapshot";
import { PHOTO_COMPOSITE_GLSL } from "./voronoi-glsl";
import { configureFlakeTexture, createVisualizerRenderer, flakeTextureFromTile, resizeRenderer, webglAvailable } from "./webgl";

export type EnginePhotoInput = {
  image: HTMLImageElement | HTMLCanvasElement;
  mask: Float32Array;
  quad: FloorQuad;
  width: number;
  height: number;
  contactAo?: Float32Array;
  horizonY?: number;
};

export type EngineStatus = {
  ready: boolean;
  mode: "photo" | "empty";
  yaw: number;
  pitch: number;
};

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That photo couldn't be loaded."));
    image.src = src;
  });
}

function pixelsFromImage(image: HTMLImageElement | HTMLCanvasElement, width: number, height: number): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return new Uint8ClampedArray(width * height * 4);
  ctx.drawImage(image, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

async function maskFromUrl(src: string, width: number, height: number): Promise<Float32Array | null> {
  try {
    const image = await loadHtmlImage(src);
    return rasterMaskFromRgba(pixelsFromImage(image, width, height), width, height);
  } catch {
    return null;
  }
}

function polygonMask(room: SampleRoom, width: number, height: number): Float32Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const mask = new Float32Array(width * height);
  if (!ctx) return mask;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  room.mask.forEach(([x, y], index) => {
    if (index === 0) ctx.moveTo(x * width, y * height);
    else ctx.lineTo(x * width, y * height);
  });
  ctx.closePath();
  for (const hole of room.holes ?? []) {
    hole.forEach(([x, y], index) => {
      if (index === 0) ctx.moveTo(x * width, y * height);
      else ctx.lineTo(x * width, y * height);
    });
    ctx.closePath();
  }
  ctx.fill("evenodd");
  return rasterMaskFromRgba(ctx.getImageData(0, 0, width, height).data, width, height);
}

function dataTexture(values: Float32Array, width: number, height: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(floatToRgba(values), width, height, THREE.RGBAFormat);
  texture.needsUpdate = true;
  texture.flipY = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

function rgbaTexture(values: Uint8ClampedArray, width: number, height: number, srgb: boolean): THREE.DataTexture {
  const texture = new THREE.DataTexture(values, width, height, THREE.RGBAFormat);
  texture.needsUpdate = true;
  texture.flipY = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return texture;
}

export class FloorVisualizerEngine {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: THREE.WebGLRenderer;
  private flakeMap: THREE.Texture | null = null;
  private flakeTile: { data: Uint8ClampedArray; width: number; height: number } | null = null;
  private mode: "photo" | "empty" = "empty";
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private photoScene = new THREE.Scene();
  private photoCamera = new THREE.PerspectiveCamera(50, 1, 0.05, 80);
  private photoFloor: THREE.Mesh | null = null;
  private photoTarget: THREE.WebGLRenderTarget | null = null;
  private compositeMaterial: THREE.ShaderMaterial | null = null;
  private compositeScene = new THREE.Scene();
  private compositeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private photoMaps: PhotoMaps | null = null;
  private photoSize = { width: 1280, height: 720 };
  private photoTileRepeat: [number, number] = [18, 18];
  private panX = 0;
  private panY = 0;
  private photoZoom = 1;
  private viewWindow = { u0: 0, v0: 0, u1: 1, v1: 1, x: 0, y: 0, viewW: 1280, viewH: 720 };
  private frame = 0;
  private raf = 0;
  private disposed = false;
  private cssWidth = 1;
  private cssHeight = 1;
  status: EngineStatus = { ready: false, mode: "empty", yaw: 0, pitch: 0 };

  constructor(canvas: HTMLCanvasElement) {
    if (!webglAvailable()) throw new Error("WEBGL_UNAVAILABLE");
    this.canvas = canvas;
    this.renderer = createVisualizerRenderer(canvas);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
    this.compositeScene.add(quad);
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  setFlakeTexture(data: Uint8ClampedArray, width: number, height: number): void {
    this.flakeMap?.dispose();
    this.flakeTile = { data, width, height };
    this.flakeMap = flakeTextureFromTile(data, width, height, this.renderer);
    this.refreshFloorMaterials();
  }

  setSolidColor(hex: string): void {
    this.flakeMap?.dispose();
    this.flakeMap = null;
    this.refreshFloorMaterials(hex);
  }

  resize(cssWidth: number, cssHeight: number): void {
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);
    resizeRenderer(this.renderer, this.cssWidth, this.cssHeight);
    this.photoCamera.aspect = this.photoSize.width / Math.max(1, this.photoSize.height);
    this.photoCamera.updateProjectionMatrix();
  }

  private photoRepeats(quad: FloorQuad): [number, number] {
    return [quad.worldInches.width / FLAKE_TILE_INCHES, quad.worldInches.depth / FLAKE_TILE_INCHES];
  }

  containRect(): { x: number; y: number; w: number; h: number } {
    if (this.mode !== "photo") return { x: 0, y: 0, w: this.cssWidth, h: this.cssHeight };
    return photoContainRect(this.cssWidth, this.cssHeight, this.photoSize.width, this.photoSize.height);
  }

  clientToPhoto(cssX: number, cssY: number): { x: number; y: number } {
    const box = this.containRect();
    this.viewWindow = photoViewWindow(this.photoSize.width, this.photoSize.height, this.photoZoom, this.panX, this.panY);
    return canvasPointToPhoto(cssX, cssY, box, this.viewWindow);
  }

  async showPhotoRoom(room: SampleRoom): Promise<void> {
    const image = await loadHtmlImage(room.image);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    const mask =
      (room.maskImage ? await maskFromUrl(room.maskImage, width, height) : null) ??
      (room.floorMaskImage ? await maskFromUrl(room.floorMaskImage, width, height) : null) ??
      polygonMask(room, width, height);
    if (room.stemMaskImage) {
      const stem = await maskFromUrl(room.stemMaskImage, width, height);
      if (stem) {
        for (let i = 0; i < mask.length; i += 1) mask[i] = Math.max(mask[i]!, stem[i]!);
      }
    }
    const quad = room.floorQuad ?? {
      quadImage: [
        [width * 0.2, height * 0.45],
        [width * 0.8, height * 0.45],
        [width * 0.95, height - 1],
        [width * 0.05, height - 1],
      ] as FloorQuad["quadImage"],
      worldInches: { width: 240, depth: 180 },
    };
    await this.showPhoto({ image, mask, quad, width, height });
  }

  async showPhoto(input: EnginePhotoInput): Promise<void> {
    this.clearPhoto();
    this.mode = "photo";
    this.photoSize = { width: input.width, height: input.height };
    // Uploaded masks often extend past a tight depth quad. Render a larger plane
    // so flake still covers the segmented floor while the camera stays fitted to the quad.
    const planeCover = 6;
    const baseRepeat = this.photoRepeats(input.quad);
    this.photoTileRepeat = [baseRepeat[0] * planeCover, baseRepeat[1] * planeCover];
    const pixels = pixelsFromImage(input.image, input.width, input.height);
    this.photoMaps = extractPhotoMaps(pixels, input.width, input.height, input.mask, {
      contactAo: input.contactAo,
      horizon: input.horizonY,
    });
    const fitted = fitCameraToFloorQuad(input.quad, input.width, input.height);
    this.photoCamera = fitted.camera;
    this.photoScene = new THREE.Scene();
    this.photoScene.background = new THREE.Color(0x000000);
    const floorGeo = new THREE.PlaneGeometry(fitted.floorWidth * planeCover, fitted.floorDepth * planeCover, 1, 1);
    floorGeo.rotateX(-Math.PI / 2);
    floorGeo.setAttribute("uv2", floorGeo.getAttribute("uv")!.clone());
    const floorMat = this.flakeMap
      ? createFloorShaderMaterial(this.flakeMap, 5.6, this.photoTileRepeat)
      : new THREE.MeshBasicMaterial({ color: 0x888888 });
    this.photoFloor = new THREE.Mesh(floorGeo, floorMat);
    this.photoScene.add(this.photoFloor);
    this.photoTarget = new THREE.WebGLRenderTarget(input.width, input.height, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.photoTarget.texture.colorSpace = THREE.NoColorSpace;
    const photoTex = new THREE.Texture(input.image as HTMLImageElement);
    photoTex.colorSpace = THREE.SRGBColorSpace;
    photoTex.needsUpdate = true;
    photoTex.minFilter = THREE.LinearFilter;
    photoTex.flipY = true;
    this.compositeMaterial = this.buildCompositeMaterial(photoTex);
    const mesh = this.compositeScene.children[0] as THREE.Mesh;
    mesh.material = this.compositeMaterial;
    this.photoZoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.photoCamera.aspect = input.width / Math.max(1, input.height);
    this.photoCamera.updateProjectionMatrix();
    this.status = { ready: true, mode: "photo", yaw: 0, pitch: 0 };
  }

  pointerDown(x: number, y: number): void {
    this.dragging = true;
    this.lastX = x;
    this.lastY = y;
  }

  pointerMove(x: number, y: number): void {
    if (!this.dragging) return;
    const dx = x - this.lastX;
    const dy = y - this.lastY;
    this.lastX = x;
    this.lastY = y;
    if (this.mode === "photo") {
      const box = this.containRect();
      this.panX -= dx * (this.photoSize.width / Math.max(1, box.w)) / this.photoZoom;
      this.panY -= dy * (this.photoSize.height / Math.max(1, box.h)) / this.photoZoom;
    }
  }

  pointerUp(): void {
    this.dragging = false;
  }

  zoomBy(delta: number): void {
    if (this.mode === "photo") {
      this.photoZoom = Math.max(1, Math.min(2, this.photoZoom + delta));
    }
  }

  setPhotoZoom(zoom: number): void {
    this.photoZoom = Math.max(1, Math.min(2, zoom));
  }

  capturePhotoCanvas(): HTMLCanvasElement {
    this.renderFrame();
    const box = this.containRect();
    const scaleX = this.canvas.width / Math.max(1, this.cssWidth);
    const scaleY = this.canvas.height / Math.max(1, this.cssHeight);
    const sx = Math.max(0, Math.round(box.x * scaleX));
    const sy = Math.max(0, Math.round(box.y * scaleY));
    const sw = Math.max(1, Math.round(box.w * scaleX));
    const sh = Math.max(1, Math.round(box.h * scaleY));
    const source = document.createElement("canvas");
    source.width = this.mode === "photo" ? this.photoSize.width : sw;
    source.height = this.mode === "photo" ? this.photoSize.height : sh;
    source.getContext("2d")?.drawImage(this.canvas, sx, sy, sw, sh, 0, 0, source.width, source.height);
    return source;
  }

  captureSnapshot(brand: SnapshotBrand): string {
    return canvasToPng(stampBrandedFooter(this.capturePhotoCanvas(), brand));
  }

  captureRaw(): string {
    this.renderFrame();
    return this.canvas.toDataURL("image/png");
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.clearPhoto();
    this.flakeMap?.dispose();
    this.renderer.dispose();
  }

  private refreshFloorMaterials(solidHex?: string): void {
    if (this.photoFloor) {
      const prev = this.photoFloor.material as THREE.Material;
      this.photoFloor.material = this.flakeMap ? createFloorShaderMaterial(this.flakeMap, 5.6, this.photoTileRepeat) : new THREE.MeshBasicMaterial({ color: solidHex ?? 0x888888 });
      prev.dispose();
    }
  }

  private buildCompositeMaterial(photoTex: THREE.Texture): THREE.ShaderMaterial {
    const maps = this.photoMaps!;
    return new THREE.ShaderMaterial({
      uniforms: {
        uPhoto: { value: photoTex },
        uFloor: { value: this.photoTarget!.texture },
        uMask: { value: dataTexture(maps.mask, maps.width, maps.height) },
        uShadow: { value: dataTexture(maps.shadow, maps.width, maps.height) },
        uContact: { value: dataTexture(maps.contact, maps.width, maps.height) },
        uHighlight: { value: dataTexture(maps.highlight, maps.width, maps.height) },
        uReflection: { value: rgbaTexture(maps.reflection, maps.width, maps.height, true) },
        uPhotoSize: { value: new THREE.Vector2(maps.width, maps.height) },
        uView: { value: new THREE.Vector4(0, 0, 1, 1) },
        uUseFlakeMap: { value: this.flakeMap ? 1 : 0 },
        uRoughness: { value: PHOTO_ROUGHNESS },
        uFresnelScale: { value: PHOTO_FRESNEL_SCALE },
        uHorizon: { value: maps.horizon / Math.max(1, maps.height) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        uniform sampler2D uPhoto;
        uniform sampler2D uFloor;
        uniform sampler2D uMask;
        uniform sampler2D uShadow;
        uniform sampler2D uContact;
        uniform sampler2D uHighlight;
        uniform sampler2D uReflection;
        uniform vec2 uPhotoSize;
        uniform vec4 uView;
        uniform float uUseFlakeMap;
        uniform float uRoughness;
        uniform float uFresnelScale;
        uniform float uHorizon;
        ${PHOTO_COMPOSITE_GLSL}
        void main() {
          vec2 uv = vec2(mix(uView.x, uView.z, vUv.x), mix(uView.y, uView.w, 1.0 - vUv.y));
          vec2 photoUv = vec2(uv.x, 1.0 - uv.y);
          vec3 photo = texture2D(uPhoto, photoUv).rgb;
          float mask = texture2D(uMask, uv).r;
          mask = smoothstep(0.18, 0.82, mask);
          vec3 outColor = photo;
          if (mask > 0.001) {
            vec3 albedo = photo;
            if (uUseFlakeMap > 0.5) albedo = texture2D(uFloor, photoUv).rgb;
            float shadow = texture2D(uShadow, uv).r;
            float contact = texture2D(uContact, uv).r;
            albedo *= shadow * (1.0 - contact * 0.42);
            float highlight = texture2D(uHighlight, uv).r;
            vec3 hi = mix(vec3(1.0), albedo * 1.18, 0.82) * pow(highlight, 1.35);
            albedo = screenBlend(hi, albedo);
            float span = max(0.08, 1.0 - uHorizon);
            float depth = clamp((uv.y - uHorizon) / span, 0.0, 1.0);
            float fresnel = 0.06 + 0.94 * pow(1.0 - depth, 2.2);
            float gloss = pow(1.0 - uRoughness, 1.7);
            vec3 refl = texture2D(uReflection, uv).rgb;
            float amount = clamp(fresnel * gloss * uFresnelScale, 0.0, 0.42);
            albedo = mix(albedo, screenBlend(refl, albedo), amount);
            outColor = mix(photo, albedo, mask);
          }
          gl_FragColor = vec4(linearToSRGB(outColor), 1.0);
        }
      `,
    });
  }

  private loop(): void {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    this.renderFrame();
  }

  private renderFrame(): void {
    this.frame += 1;
    if (this.mode === "photo" && this.photoFloor && this.photoTarget && this.compositeMaterial) {
      this.viewWindow = photoViewWindow(this.photoSize.width, this.photoSize.height, this.photoZoom, this.panX, this.panY);
      this.compositeMaterial.uniforms.uView.value.set(this.viewWindow.u0, this.viewWindow.v0, this.viewWindow.u1, this.viewWindow.v1);
      this.compositeMaterial.uniforms.uUseFlakeMap.value = this.flakeMap ? 1 : 0;
      this.photoCamera.clearViewOffset();
      this.photoCamera.aspect = this.photoSize.width / Math.max(1, this.photoSize.height);
      this.photoCamera.updateProjectionMatrix();
      this.renderer.setRenderTarget(this.photoTarget);
      this.renderer.render(this.photoScene, this.photoCamera);
      this.renderer.setRenderTarget(null);
      this.renderer.setViewport(0, 0, this.cssWidth, this.cssHeight);
      this.renderer.setClearColor(0x1b2026, 1);
      this.renderer.clear();
      const box = this.containRect();
      this.renderer.setViewport(box.x, this.cssHeight - box.y - box.h, box.w, box.h);
      this.renderer.render(this.compositeScene, this.compositeCamera);
      this.renderer.setViewport(0, 0, this.cssWidth, this.cssHeight);
    }
  }

  private clearPhoto(): void {
    this.photoFloor?.geometry.dispose();
    this.photoFloor = null;
    this.photoTarget?.dispose();
    this.photoTarget = null;
    this.compositeMaterial?.dispose();
    this.compositeMaterial = null;
    this.photoMaps = null;
    this.photoScene = new THREE.Scene();
  }
}

export { configureFlakeTexture, webglAvailable };
export type { SnapshotBrand };

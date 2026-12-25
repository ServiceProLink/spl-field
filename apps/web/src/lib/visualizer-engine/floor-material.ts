import * as THREE from "three";
import { VORONOI_FUNCTIONS_GLSL, VORONOI_UNIFORMS_GLSL } from "./voronoi-glsl";

function tileRepeatVec(value: number | [number, number] | undefined, fallback: number): THREE.Vector2 {
  if (Array.isArray(value)) return new THREE.Vector2(value[0], value[1]);
  const n = value ?? fallback;
  return new THREE.Vector2(n, n);
}

export function createFloorShaderMaterial(flakeMap: THREE.Texture, voronoiScale = 5.4, tileRepeat: number | [number, number] = 18.0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uFlakeMap: { value: flakeMap },
      uVoronoiScale: { value: voronoiScale },
      uTileRepeat: { value: tileRepeatVec(tileRepeat, 18) },
    },
    vertexShader: `
      varying vec2 vFloorUv;
      void main() {
        vFloorUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vFloorUv;
      ${VORONOI_UNIFORMS_GLSL}
      ${VORONOI_FUNCTIONS_GLSL}
      void main() {
        vec4 flake = sampleVoronoiFlake(vFloorUv);
        gl_FragColor = vec4(flake.rgb, 1.0);
      }
    `,
  });
}

import * as THREE from "three";
import { VORONOI_FUNCTIONS_GLSL, VORONOI_UNIFORMS_GLSL } from "./voronoi-glsl";

export type FlakeMaterialOptions = {
  flakeMap: THREE.Texture | null;
  solidColor?: THREE.ColorRepresentation;
  envMap?: THREE.Texture | null;
  aoMap?: THREE.Texture | null;
  voronoiScale?: number;
  tileRepeat?: number | [number, number];
  glossy?: boolean;
};

function tileRepeatVec(value: number | [number, number] | undefined, fallback: number): THREE.Vector2 {
  if (Array.isArray(value)) return new THREE.Vector2(value[0], value[1]);
  const n = value ?? fallback;
  return new THREE.Vector2(n, n);
}

export function createFloorPhysicalMaterial(options: FlakeMaterialOptions): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: options.flakeMap ? 0xffffff : (options.solidColor ?? 0x888888),
    map: options.flakeMap,
    roughness: 0.08,
    metalness: 0.0,
    clearcoat: options.glossy === false ? 0.35 : 1.0,
    clearcoatRoughness: 0.22,
    envMap: options.envMap ?? null,
    envMapIntensity: 0.9,
    reflectivity: 0.55,
    aoMap: options.aoMap ?? null,
    aoMapIntensity: 0.55,
  });

  if (!options.flakeMap) return material;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFlakeMap = { value: options.flakeMap };
    shader.uniforms.uVoronoiScale = { value: options.voronoiScale ?? 1.15 };
    shader.uniforms.uTileRepeat = { value: tileRepeatVec(options.tileRepeat, 3.69) };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vFloorUv;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvFloorUv = (modelMatrix * vec4(transformed, 1.0)).xz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec2 vFloorUv;\n${VORONOI_UNIFORMS_GLSL}\n${VORONOI_FUNCTIONS_GLSL}`)
      .replace(
        "#include <map_fragment>",
        `
        vec4 flakeSample = sampleVoronoiFlake(vFloorUv);
        diffuseColor.rgb = flakeSample.rgb;
        `,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(0.12, 0.045, flakeSample.a);
        `,
      );
  };
  material.customProgramCacheKey = () => "fortress-flake-voronoi-v5";
  material.needsUpdate = true;
  return material;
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

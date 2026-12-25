/** Dual-grid Voronoi anti-tiling. Height in diffuse alpha keeps blends on chip edges. */
export const VORONOI_UNIFORMS_GLSL = `
uniform sampler2D uFlakeMap;
uniform float uVoronoiScale;
uniform vec2 uTileRepeat;
`;

export const VORONOI_FUNCTIONS_GLSL = `
vec2 flakeHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

vec2 rotate2D(vec2 origin, float angle, vec2 uv) {
  float c = cos(angle);
  float s = sin(angle);
  vec2 p = uv - origin;
  return origin + vec2(c * p.x - s * p.y, s * p.x + c * p.y);
}

struct VoronoiCell {
  vec2 origin;
  float rotation;
  float edge;
};

VoronoiCell flakeVoronoi(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  float md2 = 8.0;
  vec2 mg = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = flakeHash2(n + g);
      vec2 r = g + o - f;
      float d = pow(pow(abs(r.x), 4.0) + pow(abs(r.y), 4.0), 0.25);
      if (d < md) {
        md2 = md;
        md = d;
        mg = g + o;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  VoronoiCell cell;
  cell.origin = (n + mg) / max(uVoronoiScale, 0.0001);
  cell.rotation = flakeHash2(n + mg + 19.7).x;
  cell.edge = md2 - md;
  return cell;
}

vec4 sampleVoronoiFlake(vec2 uv) {
  VoronoiCell c1 = flakeVoronoi(uv * uVoronoiScale);
  VoronoiCell c2 = flakeVoronoi(uv * uVoronoiScale + vec2(432.0, 234.0));
  float a1 = c1.rotation * 6.28318530718;
  float a2 = c2.rotation * 6.28318530718;
  vec2 uv1 = rotate2D(c1.origin, a1, uv) * uTileRepeat;
  vec2 uv2 = rotate2D(c2.origin, a2, uv) * uTileRepeat;
  vec4 s1 = texture2D(uFlakeMap, uv1);
  vec4 s2 = texture2D(uFlakeMap, uv2);
  float hDiff = s1.a - s2.a;
  float blend = mix((c1.edge - c2.edge) * 1.5, hDiff * 10.0, clamp(abs(hDiff) * 10.0, 0.0, 1.0));
  float blendFactor = smoothstep(-0.05, 0.05, blend);
  vec3 albedo = mix(s1.rgb, s2.rgb, blendFactor);
  float height = mix(s1.a, s2.a, blendFactor);
  return vec4(albedo, height);
}
`;

export const PHOTO_COMPOSITE_GLSL = `
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 linearToSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
vec3 screenBlend(vec3 s, vec3 d) {
  return s + d - s * d;
}
`;

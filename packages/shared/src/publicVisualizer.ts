/**
 * Public white-label floor visualizer catalog and custom-blend rules.
 * Shared by the API (public config + lead validation) and the homeowner page.
 */
import { FLAKE_CHIP_COLORS, MAX_CUSTOM_BLEND_CHIPS, flakeChipLabel } from "./flakeChipColors";

export const PUBLIC_VISUALIZER_SOURCE = "Public Floor Visualizer";

export const FLOOR_SYSTEMS = [
  { id: "flake", label: "Flake Blends" },
  { id: "quartz", label: "Quartz" },
  { id: "metallic", label: "Metallic" },
  { id: "solid", label: "Solid Color" },
  { id: "stain", label: "Concrete Stain" },
] as const;

export type FloorSystemId = (typeof FLOOR_SYSTEMS)[number]["id"];

export const COLOR_FILTERS = ["Black", "Blue", "Bright", "Brown", "Dark", "Grey", "Light", "Neutral", "White"] as const;
export type ColorFilter = (typeof COLOR_FILTERS)[number];

export const FLAKE_CHIP_SIZES = ['1/4"', '1/8"', '1/16"', '1/32"'] as const;
export type FlakeChipSize = (typeof FLAKE_CHIP_SIZES)[number];

export const FLAKE_CHIP_INCHES: Record<FlakeChipSize, number> = {
  '1/4"': 0.25,
  '1/8"': 0.125,
  '1/16"': 0.0625,
  '1/32"': 0.03125,
};

export const FLAKE_TIERS = ["stocked", "premium", "catalog"] as const;
export type FlakeTier = (typeof FLAKE_TIERS)[number];

export type FloorBlend = {
  id: string;
  name: string;
  system: FloorSystemId;
  colors: string[];
  filters: ColorFilter[];
  image?: string;
  preset: boolean;
  /** Stocked / Premium / remaining Torginol catalog. Other floor systems omit this. */
  tier?: FlakeTier;
};

export type FloorQuad = {
  /** Image pixels: back-left, back-right, front-right, front-left. */
  quadImage: [[number, number], [number, number], [number, number], [number, number]];
  worldInches: { width: number; depth: number };
};

export type SampleRoomMode = "3d" | "photo";
export type SampleRoomScene = "garage" | "warehouse" | "hangar";

export type SampleRoom = {
  id: string;
  label: string;
  surface: string;
  image: string;
  /** Interactive WebGL rooms vs composited photo rooms. Defaults to photo. */
  mode?: SampleRoomMode;
  /** Procedural Three.js scene used when mode is 3d. */
  scene?: SampleRoomScene;
  /** Normalized 0–1 floor polygon. Used when a pixel mask PNG is unavailable. */
  mask: [number, number][];
  /** Optional holes (pool water, columns) cut out of the floor mask. */
  holes?: [number, number][][];
  /** Pixel-accurate floor mask PNG. White is coated floor. */
  maskImage?: string;
  /** Garage floor-only mask. Stem walls use stemMaskImage. */
  floorMaskImage?: string;
  stemMaskImage?: string;
  floorQuad?: FloorQuad;
  gloss?: number;
  shadeSigma?: number;
  glossBlobs?: [number, number, number, number, number][];
};

export function isInteractiveRoom(room: SampleRoom | null | undefined): boolean {
  return room?.mode === "3d";
}

export const SWATCH_INCHES = 7.5;

/** Map a catalog flake photo to its prebuilt seamless tile. */
export function seamlessFlakePath(image: string | undefined): string | null {
  if (!image) return null;
  const match = image.match(/\/flake\/([^/]+)\.(jpe?g|png|webp)$/i);
  if (!match) return null;
  return `/flake/seamless/${match[1]}.webp`;
}

export type CustomBlendChip = { name: string; hex: string; percent: number };
export type CustomBlendRecipe = { chipSize: FlakeChipSize; chips: CustomBlendChip[] };

function normPoly(points: [number, number][], width = 1280, height = 720): [number, number][] {
  return points.map(([x, y]) => [x / width, y / height]);
}

export const SAMPLE_ROOMS: SampleRoom[] = [
  {
    id: "garage-3d",
    label: "2-Car Garage (3D)",
    surface: "garage",
    image: "/visualizer/rooms/garage-3d.jpg",
    mode: "3d",
    scene: "garage",
    mask: [],
  },
  {
    id: "warehouse-3d",
    label: "Commercial Warehouse (3D)",
    surface: "warehouse",
    image: "/visualizer/rooms/warehouse-3d.jpg",
    mode: "3d",
    scene: "warehouse",
    mask: [],
  },
  {
    id: "hangar-3d",
    label: "Aircraft Hangar (3D)",
    surface: "hangar",
    image: "/visualizer/rooms/hangar-3d.jpg",
    mode: "3d",
    scene: "hangar",
    mask: [],
  },
  {
    id: "garage-2",
    label: "2-Car Garage (Photo)",
    surface: "garage",
    image: "/visualizer/rooms/2car-garage.jpg",
    mode: "photo",
    maskImage: "/visualizer/masks/2car-garage-mask.png",
    floorMaskImage: "/visualizer/masks/2car-garage-floor-mask.png",
    stemMaskImage: "/visualizer/masks/2car-garage-stem-baseboard-mask.png",
    floorQuad: {
      quadImage: [
        [227.81, 470.5],
        [1057.79, 470.5],
        [1686.02, 719.0],
        [-397.72, 719.0],
      ],
      worldInches: { width: 240, depth: 158.88 },
    },
    gloss: 0.16,
    shadeSigma: 1.2,
    glossBlobs: [
      [240, 575, 380, 190, 0.055],
      [680, 540, 520, 150, 0.035],
    ],
    mask: normPoly([
      [0, 719],
      [1279, 719],
      [1279, 558],
      [1054, 470.5],
      [250, 470.5],
      [0, 561],
    ]),
  },
  {
    id: "garage-3",
    label: "3-Car Garage",
    surface: "garage",
    image: "/visualizer/rooms/3car-garage.jpg",
    mode: "photo",
    maskImage: "/visualizer/masks/3car-garage-mask.png",
    floorQuad: {
      quadImage: [
        [96, 408],
        [1188, 408],
        [1360, 719],
        [-80, 719],
      ],
      worldInches: { width: 360, depth: 264 },
    },
    gloss: 0.16,
    shadeSigma: 1.4,
    mask: normPoly([
      [0, 719],
      [1279, 719],
      [1279, 468],
      [1188, 408],
      [96, 408],
      [0, 468],
    ]),
  },
  {
    id: "patio",
    label: "Covered Patio",
    surface: "patio",
    image: "/visualizer/rooms/patio.jpg",
    mode: "photo",
    maskImage: "/visualizer/masks/back-patio-mask.png",
    floorQuad: {
      quadImage: [
        [649.0, 357.0],
        [1279.0, 396.0],
        [863.03, 89.05],
        [-2525.84, 719.0],
      ],
      worldInches: { width: 191.27, depth: 303.9 },
    },
    gloss: 0.14,
    shadeSigma: 16,
    glossBlobs: [
      [300, 600, 480, 180, 0.04],
      [900, 560, 400, 160, 0.03],
    ],
    mask: normPoly([
      [0, 719],
      [1279, 719],
      [1279, 396],
      [649, 357],
      [0, 431],
    ]),
  },
  {
    id: "pool-deck",
    label: "Pool Deck",
    surface: "pool_deck",
    image: "/visualizer/rooms/pool-deck.jpg",
    mode: "photo",
    maskImage: "/visualizer/masks/pool-deck-mask.png",
    floorQuad: {
      quadImage: [
        [416.0, 289.0],
        [890.0, 288.0],
        [3074.37, 719.0],
        [-738.06, 719.0],
      ],
      worldInches: { width: 148.13, depth: 320.0 },
    },
    gloss: 0.14,
    shadeSigma: 16,
    glossBlobs: [
      [300, 600, 480, 180, 0.04],
      [900, 560, 400, 160, 0.03],
    ],
    mask: normPoly([
      [0, 719],
      [1279, 719],
      [1279, 350],
      [890, 288],
      [416, 289],
      [0, 444],
    ]),
    holes: [
      normPoly([
        [588, 288],
        [888, 292],
        [910, 300],
        [1279, 414],
        [1279, 460],
        [530, 463],
      ]),
    ],
  },
  {
    id: "front-porch",
    label: "Covered Porch",
    surface: "porch",
    image: "/visualizer/rooms/front-porch.jpg",
    mode: "photo",
    maskImage: "/visualizer/masks/front-porch-mask.png",
    floorQuad: {
      quadImage: [
        [436.06, 479.53],
        [1239.5, 460.25],
        [1152.0, 719.0],
        [-624.43, 719.0],
      ],
      worldInches: { width: 236.37, depth: 195.29 },
    },
    gloss: 0.14,
    shadeSigma: 16,
    glossBlobs: [
      [360, 620, 420, 170, 0.04],
      [900, 600, 360, 150, 0.03],
    ],
    mask: normPoly([
      [0, 719],
      [1152, 719],
      [1224, 498],
      [1000, 466],
      [200, 486],
      [0, 578],
    ]),
  },
  {
    id: "basement",
    label: "Basement / Rec Room",
    surface: "basement",
    image: "/visualizer/rooms/basement.jpg",
    mode: "photo",
    maskImage: "/visualizer/masks/basement-mask.png",
    floorQuad: {
      quadImage: [
        [522.77, 394.09],
        [1142.0, 409.0],
        [949.46, -9.13],
        [-3733.5, 719.0],
      ],
      worldInches: { width: 196.64, depth: 339.37 },
    },
    gloss: 0.14,
    shadeSigma: 16,
    glossBlobs: [
      [420, 600, 460, 180, 0.045],
      [860, 560, 380, 160, 0.03],
    ],
    mask: normPoly([
      [0, 719],
      [1279, 719],
      [1279, 598],
      [1142, 409],
      [396, 343],
      [140, 376],
      [140, 423],
      [0, 434],
    ]),
  },
  {
    id: "commercial-bay",
    label: "Commercial Bay",
    surface: "commercial",
    image: "/visualizer/rooms/commercial-bay.jpg",
    mode: "photo",
    maskImage: "/visualizer/masks/commercial-bay-mask.png",
    floorQuad: {
      quadImage: [
        [210, 318],
        [1070, 318],
        [1320, 719],
        [-40, 719],
      ],
      worldInches: { width: 288, depth: 360 },
    },
    gloss: 0.15,
    shadeSigma: 10,
    mask: normPoly([
      [0, 719],
      [1279, 719],
      [1279, 400],
      [1070, 318],
      [210, 318],
      [0, 400],
    ]),
  },
];

type FlakeDef = { name: string; image: string; colors: string[]; filters: ColorFilter[]; tier: FlakeTier };

/**
 * Fortress Floor Coatings of NWFL stocked vs premium lineup, from
 * fortress-flooring.com/floor-colors. Remaining names are authentic Torginol
 * 1/4" blends used to complete the catalog.
 */
const FLAKE_DEFS: FlakeDef[] = [
  { name: "Fortress", image: "/flake/fortress.jpg", colors: ["#4a4e52", "#c8c4bc", "#2a2e32", "#7a7e82"], filters: ["Grey", "Dark"], tier: "stocked" },
  { name: "Domino", image: "/flake/domino.jpg", colors: ["#1a1a1a", "#f2f2f2", "#8a8a8a", "#4a4a4a"], filters: ["Black", "White", "Grey"], tier: "stocked" },
  { name: "Slate Stone", image: "/flake/slatestone.jpg", colors: ["#5a646c", "#d0d4d6", "#2e3438", "#8a949c"], filters: ["Grey", "Blue"], tier: "stocked" },
  { name: "Smoke", image: "/flake/smoke.jpg", colors: ["#6a6e72", "#d4d6d8", "#3a3e42", "#9aa0a4"], filters: ["Grey"], tier: "stocked" },
  { name: "Driftwood", image: "/flake/driftwood.jpg", colors: ["#8a7a68", "#d8cfc2", "#5a4e42", "#b0a090"], filters: ["Brown", "Neutral", "Light"], tier: "stocked" },
  { name: "Pebble Beach", image: "/flake/pebble-beach.jpg", colors: ["#8a8478", "#e4ddd2", "#5a564c", "#b8b0a4"], filters: ["Neutral", "Light", "Grey"], tier: "stocked" },
  { name: "Sandstone", image: "/flake/sandstone.jpg", colors: ["#c4a878", "#efe4cc", "#8a7048", "#d8c4a0"], filters: ["Brown", "Light", "Neutral"], tier: "stocked" },
  { name: "River Rock", image: "/flake/river-rock.jpg", colors: ["#6a6660", "#c8c2b8", "#3a3834", "#8a847c"], filters: ["Grey", "Neutral"], tier: "stocked" },
  { name: "Twilight", image: "/flake/twilight.jpg", colors: ["#3a3450", "#c8c4d4", "#1c1830", "#6a6480"], filters: ["Dark", "Blue", "Grey"], tier: "stocked" },
  { name: "Pecan", image: "/flake/pecan.jpg", colors: ["#8a5e3c", "#d8b898", "#5a3a24", "#b07a52"], filters: ["Brown", "Light"], tier: "stocked" },
  { name: "Madras", image: "/flake/madras.jpg", colors: ["#8a5a3a", "#d8c4a0", "#3a2a22", "#b07a52"], filters: ["Brown", "Neutral"], tier: "stocked" },
  { name: "Cabin Fever", image: "/flake/cabin-fever.jpg", colors: ["#6b3a2a", "#c4a484", "#3e241c", "#8d5a42"], filters: ["Brown", "Dark"], tier: "premium" },
  { name: "Cyberspace", image: "/flake/cyberspace.jpg", colors: ["#3a4a5c", "#c5d0d8", "#1c2834", "#6a7c8c"], filters: ["Blue", "Grey", "Dark"], tier: "premium" },
  { name: "Fog", image: "/flake/fog.jpg", colors: ["#b8bcc0", "#eceeef", "#8a9096", "#d4d8db"], filters: ["Grey", "Light", "White"], tier: "premium" },
  { name: "Sea Serpent", image: "/flake/sea-serpent.jpg", colors: ["#2f6f6a", "#d0e4e0", "#1a3f3c", "#5a9a94"], filters: ["Blue", "Bright"], tier: "premium" },
  { name: "Blue Jay", image: "/flake/bluejay.jpg", colors: ["#3d6f9c", "#d7e4ee", "#1f3f5c", "#7aa0b8"], filters: ["Blue", "Light"], tier: "premium" },
  { name: "Cardinal", image: "/flake/cardinal.jpg", colors: ["#8b2e2e", "#d8c4b0", "#4a1818", "#b85a4a"], filters: ["Bright", "Brown"], tier: "premium" },
  { name: "Coffee Bean", image: "/flake/coffee-bean.jpg", colors: ["#3a2a22", "#8a7060", "#1c1410", "#5a4438"], filters: ["Brown", "Dark", "Black"], tier: "premium" },
  { name: "Basil", image: "/flake/basil.jpg", colors: ["#6b7a4a", "#c5c8a8", "#3f4a2c", "#8d9a62"], filters: ["Neutral", "Light"], tier: "catalog" },
  { name: "Chestnut", image: "/flake/chestnut.jpg", colors: ["#6a4330", "#c4a07a", "#3d261c", "#8d6244"], filters: ["Brown"], tier: "catalog" },
  { name: "Cinnamon", image: "/flake/cinnamon.jpg", colors: ["#8a4e32", "#d2b08a", "#5a2e1c", "#b06a48"], filters: ["Brown", "Bright"], tier: "catalog" },
  { name: "Coyote", image: "/flake/coyote.jpg", colors: ["#b08958", "#8a6840", "#d8c4a0", "#4a3426"], filters: ["Brown", "Neutral"], tier: "catalog" },
  { name: "Creekbed", image: "/flake/creekbed.jpg", colors: ["#8a8478", "#c8c2b8", "#5a564c", "#d8cfc0"], filters: ["Brown", "Neutral", "Grey"], tier: "catalog" },
  { name: "Graphite", image: "/flake/graphite.jpg", colors: ["#3a3e42", "#9aa0a4", "#1c1e20", "#6a7074"], filters: ["Grey", "Dark", "Black"], tier: "catalog" },
  { name: "Gravel", image: "/flake/gravel.jpg", colors: ["#d8d6d1", "#9aa0a6", "#5c6166", "#f2f0ea"], filters: ["Grey", "Light"], tier: "catalog" },
  { name: "Hog", image: "/flake/hog.jpg", colors: ["#7a5a42", "#c8b09a", "#4a3426", "#9a7458"], filters: ["Brown", "Neutral"], tier: "catalog" },
  { name: "Latte", image: "/flake/latte.jpg", colors: ["#c4a888", "#efe4d4", "#8a7058", "#d8c4a8"], filters: ["Brown", "Light", "Neutral"], tier: "catalog" },
  { name: "Madras Without White", image: "/flake/madras.jpg", colors: ["#7a4e32", "#c4a078", "#3a281c", "#a06a48"], filters: ["Brown"], tier: "catalog" },
  { name: "Nightfall", image: "/flake/nightfall.jpg", colors: ["#1f2328", "#5a616a", "#0e1114", "#3a4048"], filters: ["Black", "Dark", "Grey"], tier: "catalog" },
  { name: "Nutmeg", image: "/flake/nutmeg.jpg", colors: ["#7a5238", "#c8a888", "#4a3020", "#9a6a48"], filters: ["Brown"], tier: "catalog" },
  { name: "Olive Grove", image: "/flake/olive-grove.jpg", colors: ["#5a6238", "#c4c8a0", "#343820", "#7a8450"], filters: ["Neutral", "Dark"], tier: "catalog" },
  { name: "Orbit", image: "/flake/orbit.jpg", colors: ["#2f5f9c", "#1a1a1a", "#f2f2f2", "#8a9096"], filters: ["Blue", "Dark"], tier: "catalog" },
  { name: "Outback", image: "/flake/outback.jpg", colors: ["#c4a070", "#8a5a38", "#6a4330", "#c47868"], filters: ["Brown", "Bright"], tier: "catalog" },
  { name: "Shoreline", image: "/flake/shoreline.jpg", colors: ["#e6d3b0", "#f4efe4", "#8a6a48", "#2a2a2a"], filters: ["Brown", "Light", "Neutral"], tier: "catalog" },
  { name: "Silver Bells", image: "/flake/silver-bells.jpg", colors: ["#d8dce0", "#f4f6f8", "#9aa0a6", "#5c6166"], filters: ["Grey", "Light", "White"], tier: "catalog" },
  { name: "Stone", image: "/flake/stone.jpg", colors: ["#8a8680", "#e0dcd6", "#5a5650", "#b0aaa4"], filters: ["Grey", "Neutral", "Light"], tier: "catalog" },
  { name: "Stonehenge", image: "/flake/stonehenge.jpg", colors: ["#eceae4", "#b8bcc0", "#5a5e62", "#8a9096"], filters: ["Grey", "Light"], tier: "catalog" },
  { name: "Tidal Wave", image: "/flake/tidal-wave.jpg", colors: ["#2a5a78", "#d4e4ec", "#163448", "#5a8aa0"], filters: ["Blue"], tier: "catalog" },
  { name: "Wombat", image: "/flake/wombat.jpg", colors: ["#3a3e42", "#1a1a1a", "#8a9096", "#f0f0f0"], filters: ["Grey", "Dark", "Black"], tier: "catalog" },
];

export const STOCKED_FLAKE_NAMES = FLAKE_DEFS.filter((item) => item.tier === "stocked").map((item) => item.name);
export const PREMIUM_FLAKE_NAMES = FLAKE_DEFS.filter((item) => item.tier === "premium").map((item) => item.name);
export const REMOVED_GENERIC_FLAKE_NAMES = ["Saddle Tan", "Cappuccino", "Gravel/Gray", "Granite", "Midnight/Charcoal", "Coastal Blue"] as const;

function flakeId(name: string): string {
  return `stock_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
}

const STOCK_FLAKE: FloorBlend[] = FLAKE_DEFS.map((item) => ({
  id: flakeId(item.name),
  name: item.name,
  system: "flake" as const,
  colors: item.colors,
  filters: item.filters,
  image: item.image,
  preset: true,
  tier: item.tier,
}));

function chipFilters(chip: { family: string; tags: string[] }): ColorFilter[] {
  const filters = new Set<ColorFilter>();
  for (const tag of chip.tags) {
    if ((COLOR_FILTERS as readonly string[]).includes(tag)) filters.add(tag as ColorFilter);
  }
  if (chip.family === "Tan/Beige") {
    filters.add("Brown");
    filters.add("Light");
    filters.add("Neutral");
  }
  if (chip.family === "Red" || chip.family === "Orange" || chip.family === "Yellow" || chip.family === "Green" || chip.family === "Purple") {
    if (chip.tags.includes("Bright")) filters.add("Bright");
  }
  if (!filters.size) filters.add("Neutral");
  return [...filters];
}

/** Real Torginol/FloorWiz solid flake chips used by the Custom blend builder. */
export const CHIP_COLORS: { name: string; hex: string; filters: ColorFilter[]; code: string; family: string }[] = FLAKE_CHIP_COLORS.map((chip) => ({
  name: flakeChipLabel(chip),
  hex: chip.hex,
  filters: chipFilters(chip),
  code: chip.code,
  family: chip.family,
}));

const OTHER_SYSTEMS: FloorBlend[] = [
  { id: "quartz_shoreline", name: "Shoreline Quartz", system: "quartz", colors: ["#d8cfc0", "#8a8478", "#f2eee6", "#5a564c"], filters: ["Neutral", "Light"], preset: true },
  { id: "quartz_graphite", name: "Graphite Quartz", system: "quartz", colors: ["#4a4e52", "#c8c4bc", "#2a2e32", "#8a8680"], filters: ["Grey", "Dark"], preset: true },
  { id: "quartz_sand", name: "Sand Dune Quartz", system: "quartz", colors: ["#d8c4a0", "#a88860", "#efe4cc", "#6a5438"], filters: ["Brown", "Light"], preset: true },
  { id: "quartz_slate", name: "Slate Quartz", system: "quartz", colors: ["#5a646c", "#d0d4d6", "#2e3438", "#8a949c"], filters: ["Grey", "Blue"], preset: true },
  { id: "metallic_pewter", name: "Pewter Metallic", system: "metallic", colors: ["#8a9096", "#d8dce0", "#4a5056", "#b8c0c6"], filters: ["Grey", "Light"], preset: true },
  { id: "metallic_copper", name: "Copper Metallic", system: "metallic", colors: ["#8a4e32", "#d2a078", "#5a2e1c", "#c47850"], filters: ["Brown", "Bright"], preset: true },
  { id: "metallic_ocean", name: "Ocean Metallic", system: "metallic", colors: ["#2a5a78", "#7ab0c4", "#163448", "#d4e4ec"], filters: ["Blue"], preset: true },
  { id: "metallic_onyx", name: "Onyx Metallic", system: "metallic", colors: ["#1f2328", "#6a7078", "#0e1114", "#3a4048"], filters: ["Black", "Dark"], preset: true },
  { id: "solid_light_gray", name: "Light Gray", system: "solid", colors: ["#c5c8cb", "#d8dbde"], filters: ["Grey", "Light"], preset: true },
  { id: "solid_medium_gray", name: "Medium Gray", system: "solid", colors: ["#8b8f93", "#6a6e72"], filters: ["Grey"], preset: true },
  { id: "solid_charcoal", name: "Charcoal", system: "solid", colors: ["#3a4048", "#2c3138"], filters: ["Dark", "Grey", "Black"], preset: true },
  { id: "solid_tan", name: "Tan", system: "solid", colors: ["#c4a574", "#a88860"], filters: ["Brown", "Light", "Neutral"], preset: true },
  { id: "solid_white", name: "White", system: "solid", colors: ["#f2f0ea", "#e4e0d8"], filters: ["White", "Light"], preset: true },
  { id: "solid_black", name: "Black", system: "solid", colors: ["#1a1a1a", "#2a2a2a"], filters: ["Black", "Dark"], preset: true },
  { id: "stain_amber", name: "Amber Stain", system: "stain", colors: ["#b07a3a", "#8a5a28"], filters: ["Brown", "Bright"], preset: true },
  { id: "stain_walnut", name: "Walnut Stain", system: "stain", colors: ["#6a4330", "#4a2e20"], filters: ["Brown", "Dark"], preset: true },
  { id: "stain_slate", name: "Slate Stain", system: "stain", colors: ["#5a646c", "#3a444c"], filters: ["Grey", "Blue"], preset: true },
  { id: "stain_ebony", name: "Ebony Stain", system: "stain", colors: ["#2a2420", "#1a1614"], filters: ["Black", "Dark", "Brown"], preset: true },
];

export function defaultFloorCatalog(): FloorBlend[] {
  return [...STOCK_FLAKE, ...OTHER_SYSTEMS];
}

export function defaultFlakeCatalog(): FloorBlend[] {
  return STOCK_FLAKE.map((item) => ({ ...item, colors: [...item.colors], filters: [...item.filters] }));
}

/** White-label heading for the company's in-stock flake tier. */
export function stockedFlakesHeading(companyName: string, slug?: string | null): string {
  const name = companyName.replace(/\s+/g, " ").trim();
  if ((slug ?? "").toLowerCase() === "fortress" || /fortress/i.test(name)) return "Fortress Stocked Flakes";
  if (!name) return "Stocked Flakes";
  const short = name.replace(/\s+(Floor Coatings|of NWFL|LLC|Inc\.?).*$/i, "").trim() || name;
  return `${short} Stocked Flakes`;
}

export function flakeBlendsInTier(blends: FloorBlend[], tier: FlakeTier): FloorBlend[] {
  return blends.filter((item) => item.system === "flake" && (item.tier ?? (item.preset ? "catalog" : "stocked")) === tier);
}

export function isFloorSystemId(value: unknown): value is FloorSystemId {
  return typeof value === "string" && FLOOR_SYSTEMS.some((item) => item.id === value);
}

export function isFlakeChipSize(value: unknown): value is FlakeChipSize {
  return typeof value === "string" && (FLAKE_CHIP_SIZES as readonly string[]).includes(value);
}

export function normalizeHex(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  const hex = raw.startsWith("#") ? raw : `#${raw}`;
  return /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.toUpperCase() : null;
}

/** Keep chip shares totaling 100. Empty or invalid mixes return null. */
export function normalizeCustomBlend(input: unknown): CustomBlendRecipe | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as { chipSize?: unknown; chips?: unknown };
  if (!isFlakeChipSize(raw.chipSize)) return null;
  if (!Array.isArray(raw.chips) || raw.chips.length < 1 || raw.chips.length > MAX_CUSTOM_BLEND_CHIPS) return null;
  const chips: CustomBlendChip[] = [];
  for (const item of raw.chips) {
    if (!item || typeof item !== "object") return null;
    const chip = item as { name?: unknown; hex?: unknown; percent?: unknown };
    const hex = normalizeHex(chip.hex);
    const name = String(chip.name ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    const percent = Number(chip.percent);
    if (!hex || !name || !Number.isFinite(percent) || percent < 0) return null;
    chips.push({ name, hex, percent });
  }
  const total = chips.reduce((sum, chip) => sum + chip.percent, 0);
  if (total <= 0) return null;
  const scaled = chips.map((chip) => ({ ...chip, percent: Math.round((chip.percent / total) * 1000) / 10 }));
  const drift = Math.round((100 - scaled.reduce((sum, chip) => sum + chip.percent, 0)) * 10) / 10;
  scaled[scaled.length - 1]!.percent = Math.round((scaled[scaled.length - 1]!.percent + drift) * 10) / 10;
  return { chipSize: raw.chipSize, chips: scaled };
}

export function blendMatchesQuery(blend: FloorBlend, query: string, filter: string | null): boolean {
  if (filter && !blend.filters.includes(filter as ColorFilter)) return false;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return blend.name.toLowerCase().includes(needle);
}

export function customBlendLabel(recipe: CustomBlendRecipe): string {
  return `Custom ${recipe.chipSize} · ${recipe.chips.map((chip) => `${chip.name} ${chip.percent}%`).join(", ")}`;
}

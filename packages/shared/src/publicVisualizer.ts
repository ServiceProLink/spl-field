/**
 * Public white-label floor visualizer catalog and custom-blend rules.
 * Shared by the API (public config + lead validation) and the homeowner page.
 */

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

export const FLAKE_CHIP_SIZES = ['1/16"', '1/8"', '1/4"'] as const;
export type FlakeChipSize = (typeof FLAKE_CHIP_SIZES)[number];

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

export type SampleRoom = {
  id: string;
  label: string;
  surface: string;
  image: string;
  /** Normalized 0–1 floor polygon. Used when a pixel mask PNG is unavailable. */
  mask: [number, number][];
  /** Optional holes (pool water, columns) cut out of the floor mask. */
  holes?: [number, number][][];
  /** Pixel-accurate floor mask PNG. White is coated floor. */
  maskImage?: string;
};

export type CustomBlendChip = { name: string; hex: string; percent: number };
export type CustomBlendRecipe = { chipSize: FlakeChipSize; chips: CustomBlendChip[] };

export const SAMPLE_ROOMS: SampleRoom[] = [
  {
    id: "garage-2",
    label: "2-Car Garage",
    surface: "garage",
    image: "/visualizer/rooms/2car-garage.jpg",
    maskImage: "/visualizer/masks/garage-2.png",
    mask: [
      [0.0, 1.0],
      [1.0, 1.0],
      [0.9992, 0.7589],
      [0.9875, 0.7522],
      [0.9688, 0.7405],
      [0.9500, 0.7271],
      [0.9313, 0.7137],
      [0.9125, 0.7020],
      [0.8938, 0.6886],
      [0.8750, 0.6753],
      [0.8562, 0.6636],
      [0.8375, 0.6502],
      [0.8187, 0.6435],
      [0.7891, 0.6444],
      [0.7703, 0.6444],
      [0.2531, 0.6444],
      [0.2469, 0.6486],
      [0.2344, 0.6528],
      [0.1953, 0.6569],
      [0.1797, 0.6639],
      [0.1719, 0.6667],
      [0.1719, 0.6736],
      [0.1641, 0.6778],
      [0.1406, 0.6847],
      [0.1172, 0.6903],
      [0.1141, 0.6806],
      [0.1062, 0.6873],
      [0.0938, 0.6960],
      [0.0781, 0.7060],
      [0.0625, 0.7159],
      [0.0469, 0.7258],
      [0.0313, 0.7345],
      [0.0156, 0.7470],
      [0.0, 0.7557],
    ],
  },
  {
    id: "garage-3",
    label: "3-Car Garage",
    surface: "garage",
    image: "/visualizer/rooms/3car-garage.jpg",
    mask: [
      [0.0, 1.0],
      [1.0, 1.0],
      [0.9992, 0.6667],
      [0.9688, 0.6528],
      [0.9375, 0.6389],
      [0.9063, 0.6250],
      [0.8750, 0.6111],
      [0.8438, 0.5972],
      [0.8203, 0.5861],
      [0.8125, 0.5694],
      [0.7734, 0.5667],
      [0.6094, 0.5667],
      [0.5938, 0.5681],
      [0.4063, 0.5681],
      [0.3906, 0.5694],
      [0.2422, 0.5681],
      [0.2266, 0.5653],
      [0.2109, 0.5639],
      [0.1953, 0.5708],
      [0.1797, 0.5778],
      [0.1641, 0.5847],
      [0.1484, 0.5917],
      [0.1328, 0.5986],
      [0.1172, 0.6056],
      [0.1016, 0.6125],
      [0.0859, 0.6194],
      [0.0703, 0.6264],
      [0.0547, 0.6333],
      [0.0391, 0.6403],
      [0.0234, 0.6472],
      [0.0078, 0.6542],
      [0.0, 0.6611],
    ],
  },
  {
    id: "patio",
    label: "Patio",
    surface: "patio",
    image: "/visualizer/rooms/patio.jpg",
    maskImage: "/visualizer/masks/patio.png",
    mask: [
      [0.0, 1.0],
      [1.0, 1.0],
      [0.9992, 0.5431],
      [0.9219, 0.5417],
      [0.8594, 0.5417],
      [0.7969, 0.5333],
      [0.7344, 0.5250],
      [0.6719, 0.5167],
      [0.6094, 0.5083],
      [0.5469, 0.5000],
      [0.5000, 0.4972],
      [0.4375, 0.5097],
      [0.3750, 0.5208],
      [0.3125, 0.5333],
      [0.2500, 0.5417],
      [0.1875, 0.5583],
      [0.1250, 0.5472],
      [0.0625, 0.5819],
      [0.0, 0.5944],
    ],
  },
  {
    id: "pool-deck",
    label: "Pool Deck",
    surface: "pool_deck",
    image: "/visualizer/rooms/pool-deck.jpg",
    mask: [
      [0.0, 1.0],
      [1.0, 1.0],
      [0.9992, 0.3472],
      [0.9375, 0.3222],
      [0.7813, 0.2917],
      [0.5469, 0.2847],
      [0.3438, 0.2778],
      [0.3125, 0.2764],
      [0.2813, 0.2764],
      [0.2500, 0.2778],
      [0.2188, 0.2792],
      [0.1875, 0.2819],
      [0.1875, 0.2806],
      [0.1719, 0.2847],
      [0.1563, 0.2972],
      [0.1406, 0.3083],
      [0.1250, 0.3167],
      [0.0938, 0.3264],
      [0.0625, 0.3361],
      [0.0313, 0.3458],
      [0.0, 0.3542],
    ],
    holes: [
      [
        [0.3125, 0.2778],
        [0.3906, 0.2792],
        [0.4688, 0.2806],
        [0.5469, 0.2819],
        [0.6250, 0.2847],
        [0.7031, 0.2889],
        [0.7813, 0.2958],
        [0.8594, 0.3056],
        [0.9375, 0.3194],
        [0.9984, 0.3361],
        [0.9984, 0.5528],
        [0.9375, 0.5500],
        [0.8594, 0.5361],
        [0.7813, 0.5222],
        [0.7031, 0.5083],
        [0.6250, 0.4944],
        [0.5469, 0.4806],
        [0.4688, 0.4667],
        [0.3906, 0.4556],
        [0.3281, 0.4444],
        [0.2734, 0.4306],
        [0.2344, 0.4167],
        [0.2109, 0.4000],
        [0.2000, 0.3833],
        [0.2031, 0.3611],
        [0.2188, 0.3389],
        [0.2500, 0.3167],
        [0.2813, 0.2972],
        [0.3125, 0.2833],
      ],
    ],
  },
  {
    id: "front-porch",
    label: "Front Porch",
    surface: "porch",
    image: "/visualizer/rooms/front-porch.jpg",
    maskImage: "/visualizer/masks/front-porch.png",
    mask: [
      [0.0, 1.0],
      [0.8984, 0.9986],
      [0.9078, 0.9583],
      [0.9156, 0.9028],
      [0.9234, 0.8472],
      [0.9313, 0.7917],
      [0.9375, 0.7361],
      [0.9297, 0.6667],
      [0.9063, 0.6361],
      [0.1836, 0.6333],
      [0.1664, 0.6861],
      [0.1523, 0.7083],
      [0.1516, 0.7361],
      [0.1438, 0.7500],
      [0.1211, 0.7667],
      [0.0781, 0.7833],
      [0.0359, 0.8000],
      [0.0, 0.8083],
    ],
    holes: [
      [
        [0.1844, 0.6333],
        [0.2266, 0.6333],
        [0.2266, 0.6639],
        [0.2360, 0.6778],
        [0.2438, 0.6944],
        [0.2438, 0.7181],
        [0.2359, 0.7250],
        [0.1641, 0.7250],
        [0.1641, 0.6944],
        [0.1773, 0.6806],
        [0.1844, 0.6667],
      ],
      [
        [0.8313, 0.6333],
        [0.8891, 0.6333],
        [0.8891, 0.7417],
        [0.8984, 0.7583],
        [0.9047, 0.7750],
        [0.9031, 0.8056],
        [0.8953, 0.8278],
        [0.8750, 0.8319],
        [0.8172, 0.8292],
        [0.8117, 0.8028],
        [0.8133, 0.7750],
        [0.8234, 0.7556],
        [0.8313, 0.7417],
      ],
      [
        [0.6531, 0.6542],
        [0.7734, 0.6528],
        [0.7797, 0.6889],
        [0.6250, 0.6903],
      ],
    ],
  },
  {
    id: "basement",
    label: "Basement",
    surface: "basement",
    image: "/visualizer/rooms/basement.jpg",
    maskImage: "/visualizer/masks/basement.png",
    mask: [
      [0.0, 1.0],
      [1.0, 1.0],
      [0.9992, 0.7500],
      [0.9688, 0.7083],
      [0.9375, 0.6667],
      [0.9063, 0.6528],
      [0.8750, 0.6389],
      [0.8438, 0.6250],
      [0.8125, 0.6181],
      [0.7813, 0.6111],
      [0.7500, 0.5972],
      [0.7188, 0.5833],
      [0.6875, 0.5694],
      [0.6563, 0.5556],
      [0.6250, 0.5417],
      [0.5938, 0.5347],
      [0.5625, 0.5278],
      [0.5313, 0.5208],
      [0.5000, 0.5139],
      [0.4688, 0.5069],
      [0.4375, 0.5069],
      [0.4063, 0.5000],
      [0.3750, 0.5000],
      [0.3438, 0.5000],
      [0.3125, 0.5069],
      [0.2813, 0.5139],
      [0.2500, 0.5208],
      [0.2188, 0.5278],
      [0.1875, 0.5347],
      [0.1563, 0.5417],
      [0.1250, 0.5486],
      [0.1172, 0.5556],
      [0.1094, 0.5694],
      [0.0938, 0.5861],
      [0.0625, 0.6000],
      [0.0313, 0.6111],
      [0.0, 0.6181],
    ],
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

export const CHIP_COLORS: { name: string; hex: string; filters: ColorFilter[] }[] = [
  { name: "Black", hex: "#1A1A1A", filters: ["Black", "Dark"] },
  { name: "Charcoal", hex: "#3A3E42", filters: ["Black", "Dark", "Grey"] },
  { name: "White", hex: "#F4F1EA", filters: ["White", "Light"] },
  { name: "Light Grey", hex: "#C8CCD0", filters: ["Grey", "Light"] },
  { name: "Grey", hex: "#8A9096", filters: ["Grey"] },
  { name: "Tan", hex: "#C4A574", filters: ["Brown", "Light", "Neutral"] },
  { name: "Brown", hex: "#6F4E37", filters: ["Brown"] },
  { name: "Dark Brown", hex: "#3E2A1F", filters: ["Brown", "Dark"] },
  { name: "Blue", hex: "#3D6F8C", filters: ["Blue"] },
  { name: "Light Blue", hex: "#7AA0B5", filters: ["Blue", "Light"] },
  { name: "Red", hex: "#A33B32", filters: ["Bright"] },
  { name: "Orange", hex: "#C46A2A", filters: ["Bright", "Brown"] },
  { name: "Green", hex: "#4F6B3A", filters: ["Neutral"] },
  { name: "Cream", hex: "#E6D3B0", filters: ["Light", "Neutral", "White"] },
];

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
  if (!Array.isArray(raw.chips) || raw.chips.length < 1 || raw.chips.length > 8) return null;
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

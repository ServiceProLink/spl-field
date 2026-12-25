/**
 * FloorWiz / Torginol standard solid flake library.
 * 124 solid colors with manufacturer codes, names, and hex values.
 * Multi-color, marble, and stone texture flakes are omitted because they
 * cannot be represented as a single chip color.
 */

export const FLAKE_COLOR_FAMILIES = [
  "Black",
  "White",
  "Grey",
  "Brown",
  "Tan/Beige",
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Blue",
  "Purple",
] as const;
export type FlakeColorFamily = (typeof FLAKE_COLOR_FAMILIES)[number];

export type FlakeChipColor = {
  code: string;
  name: string;
  hex: string;
  family: FlakeColorFamily;
  tags: string[];
};

export const FLAKE_CHIP_COLORS: FlakeChipColor[] = [
  { code: "F1785", name: "Tan", hex: "#D9C4A3", family: "Tan/Beige", tags: ["Light", "Brown", "Neutral"] },
  { code: "F1680", name: "Peach", hex: "#E6C4A6", family: "Red", tags: ["Pink", "Light"] },
  { code: "F9981", name: "Potter", hex: "#C2AA88", family: "Tan/Beige", tags: ["Brown", "Neutral", "Light"] },
  { code: "F5307", name: "Camelback", hex: "#BFA886", family: "Tan/Beige", tags: ["Brown", "Neutral", "Light"] },
  { code: "F9954", name: "Caramel", hex: "#B3997E", family: "Brown", tags: ["Brown", "Neutral"] },
  { code: "F6602", name: "Latte", hex: "#BC9F83", family: "Brown", tags: ["Brown", "Neutral"] },
  { code: "F1770", name: "Salmon", hex: "#BF9678", family: "Brown", tags: ["Brown", "Neutral"] },
  { code: "F5303", name: "Cappuccino", hex: "#BF9C82", family: "Brown", tags: ["Brown"] },
  { code: "F1320", name: "Fawn", hex: "#B79878", family: "Brown", tags: ["Brown", "Neutral"] },
  { code: "F6607", name: "Clay", hex: "#A28568", family: "Brown", tags: ["Brown", "Neutral"] },
  { code: "F1040", name: "Autumn Brown", hex: "#A98D6F", family: "Brown", tags: ["Brown", "Neutral"] },
  { code: "F9912", name: "Toast", hex: "#A9886C", family: "Brown", tags: ["Brown"] },
  { code: "F5117", name: "Acorn", hex: "#947757", family: "Brown", tags: ["Brown"] },
  { code: "F1640", name: "Patio Red", hex: "#A6755A", family: "Orange", tags: ["Orange", "Red", "Brown"] },
  { code: "F5935", name: "Rustic Red", hex: "#A5705D", family: "Red", tags: ["Red", "Brown"] },
  { code: "F9973", name: "Coppertone", hex: "#9C654E", family: "Orange", tags: ["Red", "Orange", "Brown"] },
  { code: "F5052", name: "Chocolate", hex: "#846856", family: "Brown", tags: ["Brown"] },
  { code: "F5304", name: "Mud", hex: "#7C6655", family: "Brown", tags: ["Brown", "Dark"] },
  { code: "F1060", name: "Brown", hex: "#6F5E56", family: "Brown", tags: ["Brown", "Neutral"] },
  { code: "F1100", name: "Cocoa Brown", hex: "#58504C", family: "Brown", tags: ["Brown", "Dark"] },
  { code: "F9996", name: "Redwood", hex: "#7A5144", family: "Red", tags: ["Red", "Brown"] },
  { code: "F9982", name: "Gravy", hex: "#745748", family: "Brown", tags: ["Brown"] },
  { code: "F1760", name: "Rose", hex: "#C79692", family: "Red", tags: ["Pink", "Light"] },
  { code: "F1080", name: "Canyon Red", hex: "#C17C6A", family: "Orange", tags: ["Orange", "Red"] },
  { code: "F1055", name: "Brick Red", hex: "#9B6A60", family: "Red", tags: ["Red"] },
  { code: "F6609", name: "Burnt Red", hex: "#9F6A60", family: "Red", tags: ["Red"] },
  { code: "F1070", name: "Burgundy", hex: "#855058", family: "Red", tags: ["Red"] },
  { code: "F2240", name: "Red", hex: "#AC535F", family: "Red", tags: ["Red"] },
  { code: "F9995", name: "Berry", hex: "#A24F4C", family: "Red", tags: ["Red"] },
  { code: "F9978", name: "Tomato", hex: "#A94544", family: "Red", tags: ["Red"] },
  { code: "F6804", name: "Gladiola", hex: "#D85849", family: "Orange", tags: ["Red", "Orange", "Bright"] },
  { code: "F2160", name: "Orange", hex: "#E76938", family: "Orange", tags: ["Orange", "Bright"] },
  { code: "F5103", name: "Sorbet", hex: "#F6A84C", family: "Orange", tags: ["Orange", "Bright"] },
  { code: "F9979", name: "Squash", hex: "#F59750", family: "Orange", tags: ["Orange", "Bright"] },
  { code: "F1570", name: "Mustard", hex: "#D0A86E", family: "Yellow", tags: ["Yellow"] },
  { code: "F6622", name: "Sunrise Yellow", hex: "#F0CB70", family: "Yellow", tags: ["Yellow", "Bright"] },
  { code: "F2200", name: "Primary Yellow", hex: "#E1AF01", family: "Yellow", tags: ["Yellow", "Bright"] },
  { code: "F1000", name: "Adobe Beige", hex: "#928672", family: "Tan/Beige", tags: ["Brown", "Neutral"] },
  { code: "F1600", name: "Olive", hex: "#938B69", family: "Green", tags: ["Brown", "Green", "Neutral"] },
  { code: "F5115", name: "Putty", hex: "#95805E", family: "Brown", tags: ["Brown"] },
  { code: "F1360", name: "Forest Green", hex: "#586955", family: "Green", tags: ["Green", "Dark"] },
  { code: "F6723", name: "Camo Green", hex: "#6B7256", family: "Green", tags: ["Green"] },
  { code: "F5102", name: "Lime", hex: "#81C96D", family: "Green", tags: ["Green", "Bright"] },
  { code: "F1430", name: "Jasper", hex: "#A5A993", family: "Green", tags: ["Green", "Light"] },
  { code: "F6613", name: "Sage", hex: "#939B86", family: "Green", tags: ["Green"] },
  { code: "F6617", name: "Teal", hex: "#24A698", family: "Blue", tags: ["Green", "Blue", "Bright"] },
  { code: "F9970", name: "Moss", hex: "#628171", family: "Green", tags: ["Green"] },
  { code: "F6611", name: "Evergreen", hex: "#546E62", family: "Green", tags: ["Green", "Dark"] },
  { code: "F9916", name: "Favre", hex: "#48665A", family: "Green", tags: ["Green", "Dark"] },
  { code: "F1420", name: "Hunter Green", hex: "#4D6961", family: "Green", tags: ["Green", "Neutral", "Dark"] },
  { code: "F9991", name: "Gardenview", hex: "#466967", family: "Green", tags: ["Green"] },
  { code: "F1560", name: "Mint Green", hex: "#517E74", family: "Green", tags: ["Green", "Dark"] },
  { code: "F9984", name: "Sonic", hex: "#628D8A", family: "Green", tags: ["Green"] },
  { code: "F9952", name: "Aquamarine", hex: "#728A89", family: "Blue", tags: ["Green", "Blue"] },
  { code: "F9968", name: "Steel Blue", hex: "#6A888B", family: "Blue", tags: ["Blue"] },
  { code: "F1200", name: "Dusk Blue", hex: "#6B8E96", family: "Blue", tags: ["Blue"] },
  { code: "F9972", name: "Moody Blue", hex: "#62757E", family: "Blue", tags: ["Blue"] },
  { code: "F9904", name: "Dark Grey", hex: "#717373", family: "Grey", tags: ["Grey", "Neutral", "Dark"] },
  { code: "F9964", name: "Sky Blue", hex: "#A3B9C1", family: "Blue", tags: ["Blue", "Light"] },
  { code: "F1720", name: "Powder Blue", hex: "#84BAD3", family: "Blue", tags: ["Blue", "Light"] },
  { code: "F9907", name: "Blue Ox", hex: "#41659C", family: "Blue", tags: ["Blue", "Bright"] },
  { code: "F6621", name: "Stormy Blue", hex: "#8B98A2", family: "Grey", tags: ["Blue", "Grey"] },
  { code: "F1140", name: "Delray Blue", hex: "#4585A6", family: "Blue", tags: ["Blue", "Bright"] },
  { code: "F9963", name: "Cobalt Blue", hex: "#5987A0", family: "Blue", tags: ["Blue"] },
  { code: "F6604", name: "Primary Blue", hex: "#4870A9", family: "Blue", tags: ["Blue", "Bright"] },
  { code: "F1790", name: "True Blue", hex: "#496A9A", family: "Blue", tags: ["Blue", "Bright"] },
  { code: "F9983", name: "Hypnotic", hex: "#435A8C", family: "Blue", tags: ["Blue"] },
  { code: "F1130", name: "Dark Blue", hex: "#3F5069", family: "Blue", tags: ["Blue", "Dark"] },
  { code: "F5920", name: "Cyberspace", hex: "#52565B", family: "Grey", tags: ["Grey", "Dark"] },
  { code: "F9969", name: "Navy", hex: "#3D4554", family: "Blue", tags: ["Blue", "Dark"] },
  { code: "F1020", name: "Amethyst", hex: "#8A75A7", family: "Purple", tags: ["Purple", "Bright"] },
  { code: "F9989", name: "Purple Haze", hex: "#8C7A89", family: "Purple", tags: ["Purple"] },
  { code: "F5104", name: "African Violet", hex: "#68566F", family: "Purple", tags: ["Purple", "Dark"] },
  { code: "F9975", name: "Raisin", hex: "#6D5451", family: "Purple", tags: ["Purple", "Brown", "Dark"] },
  { code: "F9951", name: "Plum", hex: "#5D5E6E", family: "Purple", tags: ["Purple", "Dark"] },
  { code: "F9993", name: "Grape", hex: "#605C6E", family: "Purple", tags: ["Purple"] },
  { code: "F1820", name: "White", hex: "#F0EFE8", family: "White", tags: ["White", "Light", "Neutral"] },
  { code: "F2250", name: "Semi White", hex: "#FBFBFB", family: "White", tags: ["White"] },
  { code: "F9958", name: "Alpaca White", hex: "#CBC8C2", family: "White", tags: ["White", "Grey", "Light", "Neutral"] },
  { code: "F9959", name: "Antique White", hex: "#D8D4CB", family: "White", tags: ["White", "Grey", "Light", "Neutral"] },
  { code: "F1800", name: "Whisper Gray", hex: "#CAC9C5", family: "White", tags: ["White", "Grey", "Light", "Neutral"] },
  { code: "F9960", name: "Navajo Beige", hex: "#C3BBA7", family: "Tan/Beige", tags: ["Grey", "Light", "Neutral"] },
  { code: "F5252", name: "Cement", hex: "#B4AF9D", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F9957", name: "Taupe", hex: "#BCB4A7", family: "Grey", tags: ["Grey", "Light", "Neutral"] },
  { code: "F9800", name: "Sommelier", hex: "#BEBBB4", family: "Grey", tags: ["Grey", "Light", "Neutral"] },
  { code: "F9903", name: "Online", hex: "#B8B9B5", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F1410", name: "Granite", hex: "#B8B7AF", family: "Grey", tags: ["Grey", "Light", "Neutral"] },
  { code: "F6606", name: "Neutral Gray", hex: "#A5A59F", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F9966", name: "Morning Fog", hex: "#A9AFB3", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F1480", name: "Medium Gray", hex: "#A3ADB2", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F9961", name: "Functional Gray", hex: "#9F9C95", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F5305", name: "Tabu", hex: "#A4A296", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F1090", name: "Charcoal", hex: "#898A86", family: "Grey", tags: ["Grey", "Neutral", "Dark"] },
  { code: "F1415", name: "Graphite", hex: "#707677", family: "Grey", tags: ["Grey", "Neutral", "Dark"] },
  { code: "F5306", name: "Porpoise", hex: "#7C766D", family: "Grey", tags: ["Grey", "Neutral", "Dark"] },
  { code: "F9801", name: "Dolphin", hex: "#817D76", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F9955", name: "Battleship Gray", hex: "#767577", family: "Grey", tags: ["Grey", "Dark"] },
  { code: "F5114", name: "Ebony", hex: "#656362", family: "Grey", tags: ["Grey", "Neutral", "Dark"] },
  { code: "F9902", name: "Black Iron Oxide", hex: "#3C3C3C", family: "Black", tags: ["Black", "Dark"] },
  { code: "F1050", name: "Black", hex: "#3C3C3C", family: "Black", tags: ["Black", "Dark"] },
  { code: "F9986", name: "Eggshell", hex: "#E6DFCC", family: "White", tags: ["White", "Light"] },
  { code: "F1520", name: "Milkweed", hex: "#E9E2CA", family: "White", tags: ["White", "Neutral", "Light"] },
  { code: "F9956", name: "Khaki", hex: "#DAD8CA", family: "Tan/Beige", tags: ["White", "Light", "Neutral"] },
  { code: "F1425", name: "Ivory", hex: "#ECE2CE", family: "White", tags: ["White", "Neutral", "Light"] },
  { code: "F9909", name: "Sugar Cookie", hex: "#EBE1C9", family: "White", tags: ["White", "Light", "Neutral"] },
  { code: "F9994", name: "Sand Dune", hex: "#E0D2B8", family: "White", tags: ["White", "Yellow", "Light", "Neutral"] },
  { code: "F5301", name: "Cornmeal", hex: "#EFDAB2", family: "Yellow", tags: ["Yellow", "Neutral"] },
  { code: "F5302", name: "Cardboard", hex: "#D3BC99", family: "Tan/Beige", tags: ["Brown", "Light"] },
  { code: "F9910", name: "Buttermilk", hex: "#E5D6B6", family: "White", tags: ["White", "Yellow", "Light", "Neutral"] },
  { code: "F6614", name: "Cream", hex: "#E5D3AE", family: "White", tags: ["White", "Light", "Yellow"] },
  { code: "F1400", name: "Gold", hex: "#ECC98F", family: "Yellow", tags: ["Yellow", "Light"] },
  { code: "F6601", name: "Buff", hex: "#C6B7A0", family: "Tan/Beige", tags: ["Brown", "Light", "Neutral"] },
  { code: "F9987", name: "Stone", hex: "#ABA49A", family: "Grey", tags: ["Grey", "Neutral"] },
  { code: "F9806", name: "Chiffon", hex: "#D5C2B4", family: "Red", tags: ["Pink", "Light"] },
  { code: "F1780", name: "Scone", hex: "#CDC1AC", family: "Tan/Beige", tags: ["Light", "Neutral", "Brown"] },
  { code: "F1160", name: "Dove Gray", hex: "#BCB49D", family: "Grey", tags: ["Grey", "Light", "Neutral"] },
  { code: "F5116", name: "Wigwam", hex: "#ADA08E", family: "Tan/Beige", tags: ["Brown", "Neutral"] },
  { code: "F1045", name: "Beige", hex: "#CAB7A0", family: "Tan/Beige", tags: ["Brown", "Neutral"] },
  { code: "F9971", name: "Peppermint", hex: "#C8D8D8", family: "Blue", tags: ["Blue", "Green", "Light"] },
  { code: "F9965", name: "Lavender", hex: "#DEDDDD", family: "White", tags: ["White", "Light"] },
  { code: "F9953", name: "Honeydew", hex: "#C9D5C8", family: "Green", tags: ["Green", "Light"] },
  { code: "F9962", name: "Jetstream", hex: "#BBD1CF", family: "Blue", tags: ["Blue", "Light"] },
  { code: "F9911", name: "Fossil", hex: "#D3C2A6", family: "Tan/Beige", tags: ["Brown", "Light", "Neutral"] },
  { code: "F4040", name: "Chartreuse", hex: "#ABE630", family: "Green", tags: ["Yellow", "Green", "Bright"] },
];

export const MAX_CUSTOM_BLEND_CHIPS = 12;

export function flakeChipLabel(chip: Pick<FlakeChipColor, "code" | "name">): string {
  return `${chip.code} ${chip.name}`;
}

export function flakeChipByCode(code: string): FlakeChipColor | undefined {
  const needle = code.trim().toUpperCase();
  return FLAKE_CHIP_COLORS.find((chip) => chip.code.toUpperCase() === needle);
}

export function flakeChipByHex(hex: string): FlakeChipColor | undefined {
  const needle = hex.trim().toUpperCase();
  return FLAKE_CHIP_COLORS.find((chip) => chip.hex.toUpperCase() === needle);
}

export function flakeChipByLabel(label: string): FlakeChipColor | undefined {
  const needle = label.replace(/\s+/g, " ").trim().toLowerCase();
  return FLAKE_CHIP_COLORS.find((chip) => flakeChipLabel(chip).toLowerCase() === needle || chip.code.toLowerCase() === needle);
}

export function flakeChipsMatching(query: string, family: FlakeColorFamily | null): FlakeChipColor[] {
  const needle = query.trim().toLowerCase();
  return FLAKE_CHIP_COLORS.filter((chip) => {
    if (family && chip.family !== family) return false;
    if (!needle) return true;
    const hay = `${chip.code} ${chip.name} ${chip.family} ${chip.tags.join(" ")}`.toLowerCase();
    return hay.includes(needle);
  });
}

export function defaultCustomBlendChips(): { name: string; hex: string; percent: number }[] {
  const picks = [
    { code: "F1050", percent: 25 },
    { code: "F1820", percent: 25 },
    { code: "F1090", percent: 50 },
  ];
  return picks.map((pick) => {
    const chip = flakeChipByCode(pick.code);
    if (!chip) throw new Error(`Missing default flake color ${pick.code}`);
    return { name: flakeChipLabel(chip), hex: chip.hex, percent: pick.percent };
  });
}


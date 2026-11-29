// Native side of src/ar/arMeasure.ts. The app loads it with requireOptionalNativeModule("SplArMeasure"),
// so builds without this module (Expo Go, web, current store builds) simply fall back.
export type { SplArMeasureNative, ArSupport, ArNativeResult, ArMeasureOptions } from "../../../src/ar/types";

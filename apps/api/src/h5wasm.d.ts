declare module "h5wasm/node" {
  export const ready: Promise<unknown>;
  export class File {
    constructor(path: string, mode: string);
    keys(): string[];
    get(name: string): { value: unknown } | null;
    close(): void;
  }
}

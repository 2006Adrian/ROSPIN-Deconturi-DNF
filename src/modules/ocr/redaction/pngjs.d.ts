declare module 'pngjs' {
  export interface PngOptions {
    width?: number;
    height?: number;
    colorType?: 0 | 2 | 4 | 6;
    inputColorType?: 0 | 2 | 4 | 6;
    bitDepth?: 1 | 2 | 4 | 8 | 16;
  }

  export class PNG {
    width: number;
    height: number;
    data: Buffer;
    constructor(options?: PngOptions);
    static sync: {
      read(buffer: Buffer): PNG;
      write(png: PNG, options?: PngOptions): Buffer;
    };
  }
}

/** Error carrying only a stable code: engine messages may contain document text and are never forwarded. */
export class EngineError extends Error {
  constructor(code) {
    super(code);
    this.name = 'EngineError';
    this.code = code;
  }
}

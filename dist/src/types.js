export const ENGINE_API_VERSION = '0.3.1';
export class CameraEngineError extends Error {
    code;
    details;
    constructor(code, message, details, cause) {
        super(message, cause !== undefined ? { cause } : undefined);
        this.name = 'CameraEngineError';
        this.code = code;
        this.details = details;
    }
}

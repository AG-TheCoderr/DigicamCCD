import { CameraEngineError } from '../types.js';
export const SHOOTING_MODE_REGISTRY = [
    {
        id: 'auto',
        label: 'Auto',
        defaultProfileId: 'classic-ccd',
        allowedControls: ['zoom', 'flashMode', 'timer', 'resolution'],
        hardwareIntent: { exposureMode: 'continuous', whiteBalanceMode: 'continuous', focusMode: 'continuous' },
        isDigitalApproximation: false,
    },
    {
        id: 'program',
        label: 'Program (P)',
        defaultProfileId: 'classic-ccd',
        allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'iso', 'whiteBalanceMode', 'focusZoneMode', 'profile'],
        hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
        isDigitalApproximation: false,
    },
    {
        id: 'manual',
        label: 'Manual (M)',
        defaultProfileId: 'neutral-digital',
        allowedControls: ['zoom', 'flashMode', 'iso', 'exposureTime', 'whiteBalanceMode', 'colorTemperature', 'focusMode', 'focusDistance', 'profile'],
        hardwareIntent: { exposureMode: 'manual' },
        approximationNote: 'Manual ISO/shutter/focus availability depends on active camera hardware capabilities.',
        isDigitalApproximation: false,
    },
    {
        id: 'portrait',
        label: 'Portrait',
        defaultProfileId: 'soft-glamour-portrait',
        allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'timer', 'focusZoneMode'],
        hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
        approximationNote: 'Uses soft-glamour CCD skin-protected development; does not simulate optical shallow depth-of-field.',
        isDigitalApproximation: true,
    },
    {
        id: 'landscape',
        label: 'Landscape',
        defaultProfileId: 'rich-daylight',
        allowedControls: ['zoom', 'exposureCompensation', 'resolution', 'focusZoneMode'],
        hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
        approximationNote: 'Uses rich-daylight CCD tone/color curve; does not force hardware infinity focus unless supported.',
        isDigitalApproximation: true,
    },
    {
        id: 'night',
        label: 'Night',
        defaultProfileId: 'cool-night',
        allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'iso', 'exposureTime', 'timer'],
        hardwareIntent: { exposureMode: 'continuous' },
        approximationNote: 'Digital cool-night aesthetic approximation; does not perform multi-frame computational HDR.',
        isDigitalApproximation: true,
    },
    {
        id: 'macro',
        label: 'Macro',
        defaultProfileId: 'early-2000s-compact',
        allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'focusMode', 'focusDistance', 'focusZoneMode'],
        hardwareIntent: { focusMode: 'single-shot' },
        approximationNote: 'Requests close/single-shot focus where available; does not engage an unsupported optical macro lens.',
        isDigitalApproximation: true,
    },
    {
        id: 'sports',
        label: 'Sports',
        defaultProfileId: 'neutral-digital',
        allowedControls: ['zoom', 'exposureCompensation', 'burst', 'focusZoneMode'],
        hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
        approximationNote: 'Prefers burst capture and continuous AF; shutter speed depends on hardware support.',
        isDigitalApproximation: true,
        preferBurst: true,
    },
    {
        id: 'monochrome',
        label: 'Monochrome',
        defaultProfileId: 'monochrome',
        allowedControls: ['zoom', 'flashMode', 'exposureCompensation', 'contrast', 'grain'],
        hardwareIntent: { exposureMode: 'continuous' },
        approximationNote: 'Digital monochrome CCD development.',
        isDigitalApproximation: true,
    },
    {
        id: 'video',
        label: 'Video',
        defaultProfileId: 'classic-ccd',
        allowedControls: ['zoom', 'torch', 'exposureCompensation', 'videoMode', 'videoMimeType'],
        hardwareIntent: { exposureMode: 'continuous', focusMode: 'continuous' },
        isDigitalApproximation: false,
    },
    {
        id: 'custom',
        label: 'Custom',
        defaultProfileId: 'custom',
        allowedControls: ['*'],
        hardwareIntent: {},
        isDigitalApproximation: true,
    },
];
const MODE_MAP = new Map(SHOOTING_MODE_REGISTRY.map((m) => [m.id, m]));
/**
 * Module 7: Shooting Mode Bridge
 *
 * Data-driven shooting mode registry. Mode changes apply transactionally
 * without reopening the camera stream.
 */
export class ShootingModeBridge {
    deps;
    activeMode = 'auto';
    userOverrides = {};
    constructor(deps) {
        this.deps = deps;
    }
    getState() {
        return {
            activeMode: this.activeMode,
            availableModes: SHOOTING_MODE_REGISTRY.map((m) => ({ ...m })),
            userOverrides: { ...this.userOverrides },
        };
    }
    getDefinition(modeId = this.activeMode) {
        const def = MODE_MAP.get(modeId);
        if (!def) {
            throw new CameraEngineError('INVALID_PARAMS', `Unknown shooting mode "${String(modeId)}"`);
        }
        return def;
    }
    async setMode(modeId, preserveProfileOverride = false) {
        const def = this.getDefinition(modeId);
        this.activeMode = modeId;
        if (!preserveProfileOverride) {
            this.deps.applyProfile(def.defaultProfileId);
        }
        if (Object.keys(def.hardwareIntent).length > 0) {
            await this.deps.applyHardwareIntent(def.hardwareIntent).catch(() => {
                // Non-fatal if camera isn't open yet or hardware doesn't support a hint
            });
        }
        this.notify();
        return this.getState();
    }
    recordOverride(key, value) {
        this.userOverrides[key] = value;
        this.notify();
    }
    clearOverrides() {
        this.userOverrides = {};
        this.notify();
    }
    notify() {
        this.deps.onChange(this.getState());
    }
}

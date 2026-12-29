export function generateTestPatternRgba(width, height, frameSeq) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    const wDenom = Math.max(1, width - 1);
    const hDenom = Math.max(1, height - 1);
    const hx0 = Math.floor(width * 0.4);
    const hx1 = Math.floor(width * 0.6);
    const hy0 = Math.floor(height * 0.4);
    const hy1 = Math.floor(height * 0.6);
    const seqOff = frameSeq % 5;
    for (let y = 0; y < height; y++) {
        const gBase = Math.round((y / hDenom) * 200);
        const inHy = y >= hy0 && y < hy1;
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            if (inHy && x >= hx0 && x < hx1) {
                rgba[i] = 252;
                rgba[i + 1] = 250;
                rgba[i + 2] = 248;
            }
            else {
                const checker = ((x >> 3) + (y >> 3)) % 2 === 0 ? 18 : -18;
                rgba[i] = Math.max(0, Math.min(255, Math.round((x / wDenom) * 200) + checker + seqOff));
                rgba[i + 1] = Math.max(0, Math.min(255, gBase + checker));
                rgba[i + 2] = Math.max(0, Math.min(255, 110 - checker));
            }
            rgba[i + 3] = 255;
        }
    }
    return rgba;
}
export function createFakeMediaHarness(opts = {}) {
    const defaultW = opts.width ?? 160;
    const defaultH = opts.height ?? 120;
    let openDelayMs = opts.openDelayMs ?? 0;
    let permissionDenied = false;
    let failExtractCount = 0;
    let recorderStartShouldFail = false;
    let openCount = 0;
    let frameSeq = 1;
    let developedFramesPushed = 0;
    let lastTrack = null;
    const allTracks = [];
    const devices = [
        {
            deviceId: 'cam-rear-0',
            groupId: 'grp-1',
            kind: 'videoinput',
            label: 'Rear Main Camera 12MP',
            toJSON() { return this; },
        },
        {
            deviceId: 'cam-front-1',
            groupId: 'grp-2',
            kind: 'videoinput',
            label: 'Front Selfie Camera',
            toJSON() { return this; },
        },
    ];
    const env = {
        mediaDevices: {
            async enumerateDevices() {
                return devices;
            },
            async getUserMedia(constraints) {
                if (openDelayMs > 0) {
                    await new Promise((r) => setTimeout(r, openDelayMs));
                }
                if (permissionDenied) {
                    const err = new Error('User denied camera access');
                    err.name = 'NotAllowedError';
                    throw err;
                }
                openCount++;
                const v = typeof constraints?.video === 'object' ? constraints.video : {};
                const reqDeviceId = typeof v.deviceId === 'object' && v.deviceId && 'exact' in v.deviceId
                    ? String(v.deviceId.exact)
                    : typeof v.facingMode === 'object' && v.facingMode && 'ideal' in v.facingMode && v.facingMode.ideal === 'user'
                        ? 'cam-front-1'
                        : 'cam-rear-0';
                const matched = devices.find((d) => d.deviceId === reqDeviceId) ?? devices[0];
                const w = typeof v.width === 'object' && v.width && 'ideal' in v.width
                    ? Number(v.width.ideal)
                    : defaultW;
                const h = typeof v.height === 'object' && v.height && 'ideal' in v.height
                    ? Number(v.height.ideal)
                    : defaultH;
                let readyState = 'live';
                let stopped = false;
                const endedListeners = new Set();
                const muteListeners = new Set();
                const unmuteListeners = new Set();
                const appliedConstraintsLog = [];
                const settings = {
                    deviceId: matched.deviceId,
                    groupId: matched.groupId,
                    width: w,
                    height: h,
                    frameRate: 30,
                    facingMode: matched.deviceId === 'cam-front-1' ? 'user' : 'environment',
                    focusMode: 'continuous',
                    focusDistance: 0.5,
                    zoom: 1,
                    torch: false,
                    exposureMode: 'continuous',
                    exposureCompensation: 0,
                    exposureTime: 100, // 100 * 100us = 1/100s
                    iso: 100,
                    whiteBalanceMode: 'continuous',
                    colorTemperature: 5500,
                };
                const track = {
                    id: `track-${openCount}`,
                    kind: 'video',
                    label: matched.label,
                    get readyState() {
                        return readyState;
                    },
                    getSettings() {
                        return { ...settings };
                    },
                    getCapabilities() {
                        return {
                            deviceId: matched.deviceId,
                            width: { min: 160, max: 3840 },
                            height: { min: 120, max: 2160 },
                            frameRate: { min: 15, max: 60 },
                            facingMode: [matched.deviceId === 'cam-front-1' ? 'user' : 'environment'],
                            focusMode: ['continuous', 'single-shot', 'manual'],
                            focusDistance: { min: 0.1, max: 10.0, step: 0.1 },
                            zoom: { min: 1, max: 8, step: 0.5 },
                            torch: matched.deviceId !== 'cam-front-1',
                            exposureMode: ['continuous', 'manual'],
                            exposureCompensation: { min: -2, max: 2, step: 0.25 },
                            exposureTime: { min: 10, max: 10000, step: 10 },
                            iso: { min: 50, max: 3200, step: 50 },
                            whiteBalanceMode: ['continuous', 'manual'],
                            colorTemperature: { min: 2500, max: 8000, step: 100 },
                        };
                    },
                    async applyConstraints(c) {
                        const adv = (c?.advanced?.[0] ?? {});
                        appliedConstraintsLog.push({ ...adv });
                        Object.assign(settings, adv);
                    },
                    stop() {
                        readyState = 'ended';
                        stopped = true;
                    },
                    addEventListener(type, fn) {
                        if (type === 'ended')
                            endedListeners.add(fn);
                        else if (type === 'mute')
                            muteListeners.add(fn);
                        else if (type === 'unmute')
                            unmuteListeners.add(fn);
                    },
                    removeEventListener(type, fn) {
                        if (type === 'ended')
                            endedListeners.delete(fn);
                        else if (type === 'mute')
                            muteListeners.delete(fn);
                        else if (type === 'unmute')
                            unmuteListeners.delete(fn);
                    },
                };
                const ctrl = {
                    track,
                    deviceId: matched.deviceId,
                    simulateTrackEnded() {
                        readyState = 'ended';
                        for (const fn of endedListeners)
                            fn();
                    },
                    simulateTrackMute() {
                        for (const fn of muteListeners)
                            fn();
                    },
                    simulateTrackUnmute() {
                        for (const fn of unmuteListeners)
                            fn();
                    },
                    wasStopped() {
                        return stopped;
                    },
                    getAppliedConstraints() {
                        return [...appliedConstraintsLog];
                    },
                };
                lastTrack = ctrl;
                allTracks.push(ctrl);
                const stream = {
                    id: `stream-${openCount}`,
                    getVideoTracks: () => [track],
                    getAudioTracks: () => [],
                    getTracks: () => [track],
                    addTrack() { },
                };
                return stream;
            },
        },
        isTypeSupported(mime) {
            return mime === 'video/webm;codecs=vp9,opus' || mime === 'video/webm';
        },
        createMediaRecorder(_stream, options) {
            let state = 'inactive';
            let chunkTimer = null;
            const mimeType = options?.mimeType ?? 'video/webm';
            const recorder = {
                mimeType,
                get state() {
                    return state;
                },
                ondataavailable: null,
                onstop: null,
                onerror: null,
                start(timeslice) {
                    if (recorderStartShouldFail) {
                        throw new Error('Simulated MediaRecorder.start() failure');
                    }
                    state = 'recording';
                    const emitChunk = () => {
                        const payload = opts.validVideoPayload ?? new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
                        const blob = new Blob([payload], { type: mimeType });
                        recorder.ondataavailable?.({ data: blob });
                    };
                    emitChunk();
                    if (timeslice && timeslice > 0 && !opts.validVideoPayload) {
                        chunkTimer = setInterval(emitChunk, timeslice);
                    }
                },
                stop() {
                    if (chunkTimer) {
                        clearInterval(chunkTimer);
                        chunkTimer = null;
                    }
                    state = 'inactive';
                    setTimeout(() => recorder.onstop?.(), 10);
                },
            };
            return recorder;
        },
        async extractFrame(track) {
            if (track.readyState === 'ended')
                return null;
            if (failExtractCount > 0) {
                failExtractCount--;
                return null;
            }
            const s = track.getSettings();
            const width = s.width ?? defaultW;
            const height = s.height ?? defaultH;
            return {
                width,
                height,
                rgba: generateTestPatternRgba(width, height, frameSeq++),
                sourceTimestampMs: performance.now(),
                captureSource: 'grabFrame',
            };
        },
    };
    if (opts.takePhotoResolution) {
        const tp = opts.takePhotoResolution;
        env.takePhoto = async () => ({
            width: tp.width,
            height: tp.height,
            orientationDeg: tp.orientationDeg,
            rgba: generateTestPatternRgba(tp.width, tp.height, frameSeq++),
        });
    }
    if (opts.enableDevelopedStream) {
        env.createDevelopedStream = (_w, _h, _fps) => {
            const dummyStream = {
                id: 'developed-stream',
                getVideoTracks: () => [],
                getTracks: () => [],
                addTrack() { },
            };
            return {
                stream: dummyStream,
                pushFrame() {
                    developedFramesPushed++;
                },
                dispose() { },
            };
        };
    }
    return {
        env,
        getLastTrack: () => lastTrack,
        getAllTracks: () => [...allTracks],
        setPermissionDenied: (denied) => {
            permissionDenied = denied;
        },
        setOpenDelayMs: (ms) => {
            openDelayMs = ms;
        },
        failNextExtract: (count = 1) => {
            failExtractCount = count;
        },
        failRecorderStart: (shouldFail) => {
            recorderStartShouldFail = shouldFail;
        },
        getOpenCount: () => openCount,
        getDevelopedFramesPushed: () => developedFramesPushed,
    };
}

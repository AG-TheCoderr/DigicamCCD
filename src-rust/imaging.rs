use std::cell::RefCell;
use std::sync::OnceLock;

use crate::pipeline::validate_rgba_dims;

/// Number of floats in V0.2 legacy parameter layout.
pub const LEGACY_PARAMS_LEN: usize = 26;
/// Number of floats in V0.3 extended CCD parameter layout.
pub const V3_PARAMS_LEN: usize = 48;

struct ScratchPool {
    small_a: Vec<f32>,
    small_b: Vec<f32>,
    line: Vec<f32>,
    ring: Vec<u8>,
    warp_src: Vec<u8>,
    smear_col: Vec<f32>,
}

impl ScratchPool {
    const fn new() -> Self {
        Self {
            small_a: Vec::new(),
            small_b: Vec::new(),
            line: Vec::new(),
            ring: Vec::new(),
            warp_src: Vec::new(),
            smear_col: Vec::new(),
        }
    }

    fn release_all(&mut self) {
        self.small_a = Vec::new();
        self.small_b = Vec::new();
        self.line = Vec::new();
        self.ring = Vec::new();
        self.warp_src = Vec::new();
        self.smear_col = Vec::new();
    }
}

thread_local! {
    static SCRATCH: RefCell<ScratchPool> = const { RefCell::new(ScratchPool::new()) };
}

/// Release all thread-local imaging scratch buffers so retained memory drops after capture.
pub fn release_scratch_buffers() {
    SCRATCH.with(|s| s.borrow_mut().release_all());
}

struct TransferLuts {
    srgb_to_lin: [f32; 256],
    lin_to_srgb: [u8; 4097],
}

fn luts() -> &'static TransferLuts {
    static LUTS: OnceLock<TransferLuts> = OnceLock::new();
    LUTS.get_or_init(|| {
        let mut srgb_to_lin = [0.0f32; 256];
        for i in 0..256 {
            let s = (i as f32) / 255.0;
            srgb_to_lin[i] = if s <= 0.04045 {
                s / 12.92
            } else {
                ((s + 0.055) / 1.055).powf(2.4)
            };
        }
        let mut lin_to_srgb = [0u8; 4097];
        for i in 0..=4096 {
            let l = (i as f32) / 4096.0;
            let s = if l <= 0.0031308 {
                l * 12.92
            } else {
                1.055 * l.powf(1.0 / 2.4) - 0.055
            };
            lin_to_srgb[i] = (s.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        }
        TransferLuts {
            srgb_to_lin,
            lin_to_srgb,
        }
    })
}

#[inline(always)]
fn lin_to_u8(lut: &[u8; 4097], v: f32) -> u8 {
    let idx = (v.clamp(0.0, 1.0) * 4096.0 + 0.5) as usize;
    lut[idx.min(4096)]
}

#[derive(Clone, Debug)]
pub struct ImagingParams {
    pub color_matrix: [f32; 9],
    pub exposure_ev: f32,
    pub contrast: f32,
    pub noise_amount: f32,
    pub noise_chroma: f32,
    pub noise_seed: u32,
    pub bloom_threshold: f32,
    pub bloom_strength: f32,
    pub bloom_radius: f32,
    pub diffusion_strength: f32,
    pub diffusion_radius: f32,
    pub sharpen_amount: f32,
    pub sharpen_radius: f32,
    pub sharpen_threshold: f32,
    pub lens_distortion_k1: f32,
    pub lens_chromatic_aberration: f32,
    pub lens_vignette_strength: f32,
    pub lens_vignette_softness: f32,
    // V0.3 CCD color science & optical extensions
    pub wb_temperature: f32,
    pub wb_tint: f32,
    pub saturation: f32,
    pub vibrance: f32,
    pub highlights: f32,
    pub shadows: f32,
    pub blacks: f32,
    pub whites: f32,
    pub highlight_shoulder: f32,
    pub shadow_toe: f32,
    pub ldr_rolloff: f32,
    pub skin_protect: f32,
    pub sky_blue_boost: f32,
    pub red_depth: f32,
    pub halation_strength: f32,
    pub halation_radius: f32,
    pub read_noise: f32,
    pub fixed_pattern_noise: f32,
    pub smear_strength: f32,
    pub flash_look: f32,
    pub optical_softness: f32,
}

impl Default for ImagingParams {
    fn default() -> Self {
        Self {
            color_matrix: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
            exposure_ev: 0.0,
            contrast: 0.0,
            noise_amount: 0.0,
            noise_chroma: 0.0,
            noise_seed: 1,
            bloom_threshold: 0.85,
            bloom_strength: 0.0,
            bloom_radius: 4.0,
            diffusion_strength: 0.0,
            diffusion_radius: 4.0,
            sharpen_amount: 0.0,
            sharpen_radius: 1.0,
            sharpen_threshold: 0.02,
            lens_distortion_k1: 0.0,
            lens_chromatic_aberration: 0.0,
            lens_vignette_strength: 0.0,
            lens_vignette_softness: 0.5,
            wb_temperature: 0.0,
            wb_tint: 0.0,
            saturation: 0.0,
            vibrance: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            blacks: 0.0,
            whites: 0.0,
            highlight_shoulder: 0.0,
            shadow_toe: 0.0,
            ldr_rolloff: 0.0,
            skin_protect: 0.0,
            sky_blue_boost: 0.0,
            red_depth: 0.0,
            halation_strength: 0.0,
            halation_radius: 6.0,
            read_noise: 0.0,
            fixed_pattern_noise: 0.0,
            smear_strength: 0.0,
            flash_look: 0.0,
            optical_softness: 0.0,
        }
    }
}

impl ImagingParams {
    /// Parses either V0.2 (26 floats) or V0.3 (48 floats) parameter slices with strict finiteness validation.
    pub fn from_slice_validated(s: &[f32]) -> Result<Self, i32> {
        if s.len() < LEGACY_PARAMS_LEN {
            return Err(-10);
        }
        for &v in s.iter() {
            if !v.is_finite() {
                return Err(-11);
            }
        }
        let mut p = Self::default();
        p.color_matrix.copy_from_slice(&s[0..9]);
        p.exposure_ev = s[9].clamp(-8.0, 8.0);
        p.contrast = s[10].clamp(-1.0, 1.0);
        p.noise_amount = s[11].clamp(0.0, 1.0);
        p.noise_chroma = s[12].clamp(0.0, 1.0);
        p.noise_seed = (s[13].max(0.0) as u32).max(1);
        p.bloom_threshold = s[14].clamp(0.0, 1.0);
        p.bloom_strength = s[15].clamp(0.0, 2.0);
        p.bloom_radius = s[16].clamp(0.0, 32.0);
        p.diffusion_strength = s[17].clamp(0.0, 1.0);
        p.diffusion_radius = s[18].clamp(0.0, 32.0);
        p.sharpen_amount = s[19].clamp(0.0, 3.0);
        p.sharpen_radius = s[20].clamp(0.0, 8.0);
        p.sharpen_threshold = s[21].clamp(0.0, 1.0);
        p.lens_distortion_k1 = s[22].clamp(-0.6, 0.6);
        p.lens_chromatic_aberration = s[23].clamp(-0.08, 0.08);
        p.lens_vignette_strength = s[24].clamp(0.0, 1.0);
        p.lens_vignette_softness = s[25].clamp(0.05, 2.0);

        if s.len() >= V3_PARAMS_LEN {
            p.wb_temperature = s[26].clamp(-1.0, 1.0);
            p.wb_tint = s[27].clamp(-1.0, 1.0);
            p.saturation = s[28].clamp(-1.0, 1.0);
            p.vibrance = s[29].clamp(-1.0, 1.0);
            p.highlights = s[30].clamp(-1.0, 1.0);
            p.shadows = s[31].clamp(-1.0, 1.0);
            p.blacks = s[32].clamp(-1.0, 1.0);
            p.whites = s[33].clamp(-1.0, 1.0);
            p.highlight_shoulder = s[34].clamp(0.0, 1.0);
            p.shadow_toe = s[35].clamp(0.0, 1.0);
            p.ldr_rolloff = s[36].clamp(0.0, 1.0);
            p.skin_protect = s[37].clamp(0.0, 1.0);
            p.sky_blue_boost = s[38].clamp(-0.5, 0.5);
            p.red_depth = s[39].clamp(-0.5, 0.5);
            p.halation_strength = s[40].clamp(0.0, 1.0);
            p.halation_radius = s[41].clamp(1.0, 32.0);
            p.read_noise = s[42].clamp(0.0, 1.0);
            p.fixed_pattern_noise = s[43].clamp(0.0, 0.5);
            p.smear_strength = s[44].clamp(0.0, 1.0);
            p.flash_look = s[45].clamp(0.0, 1.0);
            p.optical_softness = s[46].clamp(0.0, 1.0);
        }
        Ok(p)
    }

    pub fn is_identity_matrix(&self) -> bool {
        const ID: [f32; 9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        self.color_matrix
            .iter()
            .zip(ID.iter())
            .all(|(a, b)| (a - b).abs() < 1e-5)
    }

    pub fn has_fused_color_pass(&self, has_lut: bool) -> bool {
        has_lut
            || !self.is_identity_matrix()
            || self.exposure_ev.abs() > 1e-5
            || self.contrast.abs() > 1e-5
            || self.lens_vignette_strength > 1e-5
            || self.wb_temperature.abs() > 1e-5
            || self.wb_tint.abs() > 1e-5
            || self.saturation.abs() > 1e-5
            || self.vibrance.abs() > 1e-5
            || self.highlights.abs() > 1e-5
            || self.shadows.abs() > 1e-5
            || self.blacks.abs() > 1e-5
            || self.whites.abs() > 1e-5
            || self.highlight_shoulder > 1e-5
            || self.shadow_toe > 1e-5
            || self.ldr_rolloff > 1e-5
            || self.sky_blue_boost.abs() > 1e-5
            || self.red_depth.abs() > 1e-5
            || self.flash_look > 1e-5
    }

    pub fn is_neutral(&self, has_lut: bool) -> bool {
        !self.has_fused_color_pass(has_lut)
            && self.noise_amount <= 1e-5
            && self.read_noise <= 1e-5
            && self.fixed_pattern_noise <= 1e-5
            && self.bloom_strength <= 1e-5
            && self.halation_strength <= 1e-5
            && self.diffusion_strength <= 1e-5
            && self.optical_softness <= 1e-5
            && self.smear_strength <= 1e-5
            && self.sharpen_amount <= 1e-5
            && self.lens_distortion_k1.abs() <= 1e-5
            && self.lens_chromatic_aberration.abs() <= 1e-5
    }
}

/// Ultra-low-memory CCD imaging pipeline operating in-place on `rgba`.
/// Eliminates all three full-resolution Float32 RGB work buffers from V0.2.
/// Working color space: linear sRGB for optical/exposure/matrix math, sRGB for tonal curves & output.
pub fn process_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    params: &ImagingParams,
    curve_lut: Option<&[u8]>,
) -> Result<(), i32> {
    let expected = validate_rgba_dims(width, height, rgba.len())?;
    let has_lut = curve_lut.map(|l| l.len() >= 768).unwrap_or(false);

    // Zero-cost identity fast path for neutral mode
    if params.is_neutral(has_lut) {
        return Ok(());
    }

    let w = width as usize;
    let h = height as usize;
    let lut_ref = luts();

    // Stage 1: Inverse-mapped lens distortion & chromatic aberration (only if enabled)
    if params.lens_distortion_k1.abs() > 1e-4 || params.lens_chromatic_aberration.abs() > 1e-4 {
        apply_lens_warp_tiled(rgba, w, h, params.lens_distortion_k1, params.lens_chromatic_aberration);
    }

    // Stage 2: Fused in-place per-pixel color science pass (0 full-image extra buffers!)
    if params.has_fused_color_pass(has_lut) {
        apply_fused_color_pass(rgba, expected, w, h, params, curve_lut, lut_ref);
    }

    // Stage 3: Adaptive reduced-resolution optical bloom, halation, glamour diffusion, optical softness & optional CCD smear
    let need_bloom = params.bloom_strength > 1e-4 && params.bloom_radius >= 0.5;
    let need_halation = params.halation_strength > 1e-4 && params.halation_radius >= 0.5;
    let need_diffusion = (params.diffusion_strength > 1e-4 && params.diffusion_radius >= 0.5)
        || params.optical_softness > 1e-4;
    if need_bloom || need_halation || need_diffusion {
        apply_adaptive_optical_passes(rgba, w, h, params, lut_ref, need_bloom, need_halation, need_diffusion);
    }

    if params.smear_strength > 1e-4 {
        apply_ccd_highlight_smear(rgba, w, h, params.smear_strength);
    }

    // Stage 4: Ring-buffer restrained sharpening (3-row rolling buffer, ~36 KB at 12 MP)
    if params.sharpen_amount > 1e-4 && params.sharpen_radius >= 0.5 {
        apply_ring_buffer_sharpen(rgba, w, h, params.sharpen_amount, params.sharpen_threshold);
    }

    // Stage 5: Signal-dependent CCD shot noise, shadow read noise & optional fixed-pattern noise
    if params.noise_amount > 1e-4 || params.read_noise > 1e-4 || params.fixed_pattern_noise > 1e-4 {
        apply_ccd_noise_inplace(rgba, w, h, params);
    }

    Ok(())
}

/// Fused in-place pass: sRGB->linear, exposure, Kelvin WB + tint, 3x3 color matrix,
/// hue-dependent saturation/vibrance with skin protection, sky blue & red depth,
/// CCD tone response (shoulder, toe, LDR roll-off, highlights/shadows/blacks/whites, contrast),
/// master/RGB LUT curves, vignette, and direct-flash look.
fn apply_fused_color_pass(
    rgba: &mut [u8],
    expected: usize,
    w: usize,
    h: usize,
    p: &ImagingParams,
    curve_lut: Option<&[u8]>,
    lut_ref: &TransferLuts,
) {
    let s2l = &lut_ref.srgb_to_lin;
    let l2s = &lut_ref.lin_to_srgb;
    let m = p.color_matrix;
    let is_id_mat = p.is_identity_matrix();
    let exp_gain = 2.0f32.powf(p.exposure_ev);

    // Kelvin-like WB multipliers (linear space)
    let wb_r = exp_gain * (1.0 + p.wb_temperature * 0.22 + p.wb_tint * 0.08).max(0.2);
    let wb_g = exp_gain * (1.0 - p.wb_tint * 0.14).max(0.2);
    let wb_b = exp_gain * (1.0 - p.wb_temperature * 0.24 + p.wb_tint * 0.08).max(0.2);

    let has_hue_sat = p.saturation.abs() > 1e-4
        || p.vibrance.abs() > 1e-4
        || p.sky_blue_boost.abs() > 1e-4
        || p.red_depth.abs() > 1e-4;
    let has_tone_ops = p.highlights.abs() > 1e-4
        || p.shadows.abs() > 1e-4
        || p.blacks.abs() > 1e-4
        || p.whites.abs() > 1e-4
        || p.highlight_shoulder > 1e-4
        || p.shadow_toe > 1e-4
        || p.ldr_rolloff > 1e-4
        || p.contrast.abs() > 1e-4;
    let has_radial = p.lens_vignette_strength > 1e-4 || p.flash_look > 1e-4;
    let contrast_k = 1.0 + p.contrast * 0.85;
    let soft = p.lens_vignette_softness.max(0.05);
    let mut radial_lut = [1.0f32; 257];
    if has_radial {
        for i in 0..=256 {
            let r2 = (i as f32) * (1.0 / 256.0);
            let mut gain = 1.0f32;
            if p.lens_vignette_strength > 1e-4 {
                gain *= (1.0 - p.lens_vignette_strength * r2.powf(soft)).clamp(0.15, 1.0);
            }
            if p.flash_look > 1e-4 {
                let center_boost = 1.0 + p.flash_look * 0.24 * (-r2 * 2.2).exp();
                let edge_falloff = 1.0 - p.flash_look * 0.26 * r2;
                gain *= center_boost * edge_falloff;
            }
            radial_lut[i] = gain;
        }
    }

    let cx = (w as f32) * 0.5;
    let cy = (h as f32) * 0.5;
    let inv_cx = 1.0 / cx.max(1.0);
    let inv_cy = 1.0 / cy.max(1.0);

    let lut = curve_lut.filter(|l| l.len() >= 768);
    let slice = &mut rgba[..expected];

    for y in 0..h {
        let ny = ((y as f32) + 0.5 - cy) * inv_cy;
        let ny2 = ny * ny;
        let row_off = y * w * 4;

        for x in 0..w {
            let idx = row_off + x * 4;
            let mut r = s2l[slice[idx] as usize] * wb_r;
            let mut g = s2l[slice[idx + 1] as usize] * wb_g;
            let mut b = s2l[slice[idx + 2] as usize] * wb_b;

            // 1. Radial lens shading / vignette & direct-flash falloff via 257-entry LUT (0 powf/exp per pixel)
            if has_radial {
                let nx = ((x as f32) + 0.5 - cx) * inv_cx;
                let r2 = ((nx * nx + ny2) * 0.5).min(1.0);
                let gain = radial_lut[(r2 * 256.0) as usize];
                r *= gain;
                g *= gain;
                b *= gain;
            }

            // 2. Sensor-inspired 3x3 RGB color matrix (linear light)
            if !is_id_mat {
                let nr = m[0] * r + m[1] * g + m[2] * b;
                let ng = m[3] * r + m[4] * g + m[5] * b;
                let nb = m[6] * r + m[7] * g + m[8] * b;
                r = nr.max(0.0);
                g = ng.max(0.0);
                b = nb.max(0.0);
            }

            // 3. Controlled CCD highlight shoulder / early-compact LDR roll-off (linear light)
            if p.highlight_shoulder > 1e-4 {
                let k = p.highlight_shoulder * 1.4;
                r = r / (1.0 + k * r * 0.35) * (1.0 + k * 0.35);
                g = g / (1.0 + k * g * 0.35) * (1.0 + k * 0.35);
                b = b / (1.0 + k * b * 0.35) * (1.0 + k * 0.35);
            }
            if p.ldr_rolloff > 1e-4 {
                // Early compact CCD low-DR knee: smoothly clips bright channels above knee
                let knee = 1.0 - p.ldr_rolloff * 0.22;
                let comp = |c: f32| -> f32 {
                    if c <= knee {
                        c
                    } else {
                        let excess = c - knee;
                        let head = (1.0 - knee).max(0.05);
                        knee + (excess * head) / (head + excess)
                    }
                };
                r = comp(r);
                g = comp(g);
                b = comp(b);
            }

            // 4. Convert linear -> perceptual sRGB [0..1] for tone shaping & hue/sat
            let mut sr = (lin_to_u8(l2s, r) as f32) * (1.0 / 255.0);
            let mut sg = (lin_to_u8(l2s, g) as f32) * (1.0 / 255.0);
            let mut sb = (lin_to_u8(l2s, b) as f32) * (1.0 / 255.0);

            // 5. Tone response: shadow toe, blacks, shadows, highlights, whites, contrast
            if has_tone_ops {
                let luma = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
                let mut dl = 0.0f32;
                if p.blacks.abs() > 1e-4 {
                    let w_blk = (1.0 - luma).powi(3);
                    dl += p.blacks * 0.14 * w_blk;
                }
                if p.shadows.abs() > 1e-4 {
                    let w_shd = (1.0 - luma).powi(2) * (1.0 - (1.0 - luma).powi(3) * 0.4);
                    dl += p.shadows * 0.18 * w_shd;
                }
                if p.highlights.abs() > 1e-4 {
                    let w_hi = luma * luma;
                    dl += p.highlights * 0.18 * w_hi;
                }
                if p.whites.abs() > 1e-4 {
                    let w_wht = luma.powi(3);
                    dl += p.whites * 0.14 * w_wht;
                }
                if p.shadow_toe > 1e-4 && luma < 0.35 {
                    let t = (0.35 - luma) / 0.35;
                    dl -= p.shadow_toe * 0.08 * t * t;
                }
                if dl.abs() > 1e-5 {
                    sr = (sr + dl).clamp(0.0, 1.0);
                    sg = (sg + dl).clamp(0.0, 1.0);
                    sb = (sb + dl).clamp(0.0, 1.0);
                }
                if p.contrast.abs() > 1e-4 {
                    sr = ((sr - 0.5) * contrast_k + 0.5).clamp(0.0, 1.0);
                    sg = ((sg - 0.5) * contrast_k + 0.5).clamp(0.0, 1.0);
                    sb = ((sb - 0.5) * contrast_k + 0.5).clamp(0.0, 1.0);
                }
            }

            // 6. Hue-dependent saturation, skin-protected vibrance, sky blue & red depth
            if has_hue_sat {
                let max_c = sr.max(sg).max(sb);
                let min_c = sr.min(sg).min(sb);
                let chroma = max_c - min_c;
                let luma = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;

                // Smooth warm skin-tone weight (red > green > blue, moderate chroma)
                let skin_w = if p.skin_protect > 1e-4 && sr > sg && sg > sb && chroma > 0.03 {
                    let rg = (sr - sg) / chroma.max(1e-4);
                    let gb = (sg - sb) / chroma.max(1e-4);
                    let warm_match = (1.0 - (rg - 0.45).abs() * 2.0).clamp(0.0, 1.0)
                        * (gb * 1.8).clamp(0.0, 1.0);
                    warm_match * p.skin_protect
                } else {
                    0.0
                };

                let sat_delta = p.saturation + p.vibrance * (1.0 - chroma) * (1.0 - skin_w * 0.85);
                let sat_mul = (1.0 + sat_delta * (1.0 - skin_w * 0.5)).max(0.0);
                sr = (luma + (sr - luma) * sat_mul).clamp(0.0, 1.0);
                sg = (luma + (sg - luma) * sat_mul).clamp(0.0, 1.0);
                sb = (luma + (sb - luma) * sat_mul).clamp(0.0, 1.0);

                // Distinctive CCD sky-blue depth (deepen & enrich blues when blue dominates)
                if p.sky_blue_boost.abs() > 1e-4 && sb > sr && sb > sg {
                    let blue_dom = ((sb - sr.max(sg)) * 2.5).clamp(0.0, 1.0);
                    sb = (sb + p.sky_blue_boost * 0.14 * blue_dom).clamp(0.0, 1.0);
                    sr = (sr - p.sky_blue_boost * 0.06 * blue_dom).clamp(0.0, 1.0);
                }

                // Distinctive CCD red-channel richness (protected against skin tones)
                if p.red_depth.abs() > 1e-4 && sr > sg && sr > sb {
                    let red_dom = ((sr - sg.max(sb)) * 2.2).clamp(0.0, 1.0) * (1.0 - skin_w * 0.8);
                    sr = (sr + p.red_depth * 0.12 * red_dom).clamp(0.0, 1.0);
                    sg = (sg - p.red_depth * 0.04 * red_dom).clamp(0.0, 1.0);
                }
            }

            let mut ur = (sr * 255.0 + 0.5) as u8;
            let mut ug = (sg * 255.0 + 0.5) as u8;
            let mut ub = (sb * 255.0 + 0.5) as u8;

            // 7. Optional master/RGB 256-entry tonal curve LUT
            if let Some(clut) = lut {
                ur = clut[ur as usize];
                ug = clut[256 + ug as usize];
                ub = clut[512 + ub as usize];
            }

            slice[idx] = ur;
            slice[idx + 1] = ug;
            slice[idx + 2] = ub;
            slice[idx + 3] = 255;
        }
    }
}

/// Inverse-mapped tiled lens distortion + chromatic aberration using a single compact RGBA8 snapshot
/// (4 bytes/px instead of 36 bytes/px). Processes in 64x64 cache-friendly tiles with exact global
/// inverse coordinate mapping so tile boundaries are mathematically seamless.
fn apply_lens_warp_tiled(rgba: &mut [u8], w: usize, h: usize, k1: f32, ca: f32) {
    let total = w * h * 4;
    SCRATCH.with(|cell| {
        let mut guard = cell.borrow_mut();
        let pool = &mut *guard;
        if pool.warp_src.len() < total {
            pool.warp_src.resize(total, 0);
        }
        pool.warp_src[..total].copy_from_slice(&rgba[..total]);
        let src = &pool.warp_src[..total];

        let cx = (w as f32 - 1.0) * 0.5;
        let cy = (h as f32 - 1.0) * 0.5;
        let inv_cx = 1.0 / cx.max(1.0);
        let inv_cy = 1.0 / cy.max(1.0);
        const TILE: usize = 64;

        for ty in (0..h).step_by(TILE) {
            let y_end = (ty + TILE).min(h);
            for tx in (0..w).step_by(TILE) {
                let x_end = (tx + TILE).min(w);
                for y in ty..y_end {
                    let ny = (y as f32 - cy) * inv_cy;
                    let ny2 = ny * ny;
                    let row = y * w * 4;
                    for x in tx..x_end {
                        let nx = (x as f32 - cx) * inv_cx;
                        let r2 = nx * nx + ny2;
                        let base = 1.0 + k1 * r2;
                        let s_r = base + ca * r2;
                        let s_g = base;
                        let s_b = base - ca * r2;

                        let di = row + x * 4;
                        rgba[di] = sample_u8_channel(src, w, h, cx + nx * s_r * cx, cy + ny * s_r * cy, 0);
                        rgba[di + 1] = sample_u8_channel(src, w, h, cx + nx * s_g * cx, cy + ny * s_g * cy, 1);
                        rgba[di + 2] = sample_u8_channel(src, w, h, cx + nx * s_b * cx, cy + ny * s_b * cy, 2);
                        rgba[di + 3] = 255;
                    }
                }
            }
        }
    });
}

#[inline(always)]
fn sample_u8_channel(src: &[u8], w: usize, h: usize, fx: f32, fy: f32, ch: usize) -> u8 {
    let x = fx.clamp(0.0, (w - 1) as f32);
    let y = fy.clamp(0.0, (h - 1) as f32);
    let x0 = x as usize;
    let y0 = y as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let tx = x - x0 as f32;
    let ty = y - y0 as f32;

    let c00 = src[(y0 * w + x0) * 4 + ch] as f32;
    let c10 = src[(y0 * w + x1) * 4 + ch] as f32;
    let c01 = src[(y1 * w + x0) * 4 + ch] as f32;
    let c11 = src[(y1 * w + x1) * 4 + ch] as f32;
    let top = c00 + (c10 - c00) * tx;
    let bot = c01 + (c11 - c01) * tx;
    (top + (bot - top) * ty + 0.5).clamp(0.0, 255.0) as u8
}

/// Adaptive reduced-resolution optical bloom, warm halation, glamour diffusion, and optical softness.
/// Uses small reusable buffers (quarter-res at >= 1 MP -> ~9 MiB at 12.2 MP instead of 419 MiB!)
/// and a 1D scanline scratch for separable Gaussian blur.
fn apply_adaptive_optical_passes(
    rgba: &mut [u8],
    w: usize,
    h: usize,
    p: &ImagingParams,
    lut_ref: &TransferLuts,
    need_bloom: bool,
    need_halation: bool,
    need_diffusion: bool,
) {
    let px = w * h;
    let scale: usize = if px >= 900_000 {
        4
    } else if px >= 65_536 {
        2
    } else {
        1
    };
    let sw = (w / scale).max(1);
    let sh = (h / scale).max(1);
    let small_len = sw * sh * 3;
    let s2l = &lut_ref.srgb_to_lin;

    SCRATCH.with(|cell| {
        let mut guard = cell.borrow_mut();
        let pool = &mut *guard;
        if pool.small_a.len() < small_len {
            pool.small_a.resize(small_len, 0.0);
        }
        if pool.small_b.len() < small_len {
            pool.small_b.resize(small_len, 0.0);
        }
        let max_dim = sw.max(sh) * 3;
        if pool.line.len() < max_dim {
            pool.line.resize(max_dim, 0.0);
        }

        // 1. Highlight-driven Bloom + Halation at reduced resolution
        if need_bloom || need_halation {
            let thresh = p.bloom_threshold;
            let inv_span = 1.0 / (1.0 - thresh).max(0.05);
            let small_a = &mut pool.small_a[..small_len];
            for sy in 0..sh {
                let y0 = sy * scale;
                let y1 = (y0 + scale).min(h);
                for sx in 0..sw {
                    let x0 = sx * scale;
                    let x1 = (x0 + scale).min(w);
                    let mut ar = 0.0f32;
                    let mut ag = 0.0f32;
                    let mut ab = 0.0f32;
                    let mut cnt = 0.0f32;
                    for y in y0..y1 {
                        let row = y * w * 4;
                        for x in x0..x1 {
                            let i = row + x * 4;
                            let r = s2l[rgba[i] as usize];
                            let g = s2l[rgba[i + 1] as usize];
                            let b = s2l[rgba[i + 2] as usize];
                            let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                            if lum > thresh {
                                let excess = ((lum - thresh) * inv_span).min(1.5);
                                ar += r * excess;
                                ag += g * excess;
                                ab += b * excess;
                            }
                            cnt += 1.0;
                        }
                    }
                    let inv = 1.0 / cnt.max(1.0);
                    let di = (sy * sw + sx) * 3;
                    small_a[di] = ar * inv;
                    small_a[di + 1] = ag * inv;
                    small_a[di + 2] = ab * inv;
                }
            }

            let radius = ((p.bloom_radius.max(p.halation_radius)) / (scale as f32))
                .round()
                .clamp(1.0, 12.0) as usize;
            separable_blur_scanline(
                &mut pool.small_a[..small_len],
                &mut pool.line[..max_dim],
                sw,
                sh,
                radius,
            );

            // Bilinear upsample + composite into full-res RGBA
            let bloom_s = p.bloom_strength;
            let hal_s = p.halation_strength;
            let small = &pool.small_a[..small_len];
            let l2s = &lut_ref.lin_to_srgb;

            for y in 0..h {
                let fy = ((y as f32 + 0.5) / (scale as f32) - 0.5).clamp(0.0, (sh - 1) as f32);
                let y0 = fy as usize;
                let y1 = (y0 + 1).min(sh - 1);
                let ty = fy - y0 as f32;
                let row = y * w * 4;

                for x in 0..w {
                    let fx = ((x as f32 + 0.5) / (scale as f32) - 0.5).clamp(0.0, (sw - 1) as f32);
                    let x0 = fx as usize;
                    let x1 = (x0 + 1).min(sw - 1);
                    let tx = fx - x0 as f32;

                    let (br, bg, bb) = bilerp_rgb_f32(small, sw, x0, y0, x1, y1, tx, ty);
                    if br + bg + bb > 1e-5 {
                        let i = row + x * 4;
                        let r0 = s2l[rgba[i] as usize];
                        let g0 = s2l[rgba[i + 1] as usize];
                        let b0 = s2l[rgba[i + 2] as usize];
                        let lum_hi = 0.2126 * br + 0.7152 * bg + 0.0722 * bb;
                        // Warm red-amber halation scatter strongest on dark-edge boundaries
                        let r_out = r0 + br * bloom_s + lum_hi * hal_s * 0.95;
                        let g_out = g0 + bg * bloom_s + lum_hi * hal_s * 0.26;
                        let b_out = b0 + bb * bloom_s + lum_hi * hal_s * 0.06;
                        rgba[i] = lin_to_u8(l2s, r_out);
                        rgba[i + 1] = lin_to_u8(l2s, g_out);
                        rgba[i + 2] = lin_to_u8(l2s, b_out);
                    }
                }
            }
        }

        // 2. Glamour diffusion & optical softness at reduced resolution
        if need_diffusion {
            let eff_strength = (p.diffusion_strength + p.optical_softness * 0.35).clamp(0.0, 0.85);
            let small_b = &mut pool.small_b[..small_len];
            for sy in 0..sh {
                let y0 = sy * scale;
                let y1 = (y0 + scale).min(h);
                for sx in 0..sw {
                    let x0 = sx * scale;
                    let x1 = (x0 + scale).min(w);
                    let mut ar = 0.0f32;
                    let mut ag = 0.0f32;
                    let mut ab = 0.0f32;
                    let mut cnt = 0.0f32;
                    for y in y0..y1 {
                        let row = y * w * 4;
                        for x in x0..x1 {
                            let i = row + x * 4;
                            ar += rgba[i] as f32;
                            ag += rgba[i + 1] as f32;
                            ab += rgba[i + 2] as f32;
                            cnt += 1.0;
                        }
                    }
                    let inv = 1.0 / (cnt.max(1.0) * 255.0);
                    let di = (sy * sw + sx) * 3;
                    small_b[di] = ar * inv;
                    small_b[di + 1] = ag * inv;
                    small_b[di + 2] = ab * inv;
                }
            }

            let radius = ((p.diffusion_radius.max(2.0)) / (scale as f32))
                .round()
                .clamp(1.0, 12.0) as usize;
            separable_blur_scanline(
                &mut pool.small_b[..small_len],
                &mut pool.line[..max_dim],
                sw,
                sh,
                radius,
            );

            let small = &pool.small_b[..small_len];
            let keep = 1.0 - eff_strength;
            for y in 0..h {
                let fy = ((y as f32 + 0.5) / (scale as f32) - 0.5).clamp(0.0, (sh - 1) as f32);
                let y0 = fy as usize;
                let y1 = (y0 + 1).min(sh - 1);
                let ty = fy - y0 as f32;
                let row = y * w * 4;

                for x in 0..w {
                    let fx = ((x as f32 + 0.5) / (scale as f32) - 0.5).clamp(0.0, (sw - 1) as f32);
                    let x0 = fx as usize;
                    let x1 = (x0 + 1).min(sw - 1);
                    let tx = fx - x0 as f32;

                    let (dr, dg, db) = bilerp_rgb_f32(small, sw, x0, y0, x1, y1, tx, ty);
                    let i = row + x * 4;
                    let r0 = (rgba[i] as f32) * (1.0 / 255.0);
                    let g0 = (rgba[i + 1] as f32) * (1.0 / 255.0);
                    let b0 = (rgba[i + 2] as f32) * (1.0 / 255.0);
                    // Screen-tinted glamour blend preserves midtone contrast while softening highs
                    let sr = (r0 * keep + (1.0 - (1.0 - r0) * (1.0 - dr)) * eff_strength).clamp(0.0, 1.0);
                    let sg = (g0 * keep + (1.0 - (1.0 - g0) * (1.0 - dg)) * eff_strength).clamp(0.0, 1.0);
                    let sb = (b0 * keep + (1.0 - (1.0 - b0) * (1.0 - db)) * eff_strength).clamp(0.0, 1.0);
                    rgba[i] = (sr * 255.0 + 0.5) as u8;
                    rgba[i + 1] = (sg * 255.0 + 0.5) as u8;
                    rgba[i + 2] = (sb * 255.0 + 0.5) as u8;
                }
            }
        }
    });
}

#[inline(always)]
fn bilerp_rgb_f32(
    buf: &[f32],
    sw: usize,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    tx: f32,
    ty: f32,
) -> (f32, f32, f32) {
    let i00 = (y0 * sw + x0) * 3;
    let i10 = (y0 * sw + x1) * 3;
    let i01 = (y1 * sw + x0) * 3;
    let i11 = (y1 * sw + x1) * 3;
    let r = (buf[i00] + (buf[i10] - buf[i00]) * tx) * (1.0 - ty)
        + (buf[i01] + (buf[i11] - buf[i01]) * tx) * ty;
    let g = (buf[i00 + 1] + (buf[i10 + 1] - buf[i00 + 1]) * tx) * (1.0 - ty)
        + (buf[i01 + 1] + (buf[i11 + 1] - buf[i01 + 1]) * tx) * ty;
    let b = (buf[i00 + 2] + (buf[i10 + 2] - buf[i00 + 2]) * tx) * (1.0 - ty)
        + (buf[i01 + 2] + (buf[i11 + 2] - buf[i01 + 2]) * tx) * ty;
    (r, g, b)
}

/// In-place separable box blur (2 passes approximates Gaussian) using only a 1D scanline scratch.
fn separable_blur_scanline(buf: &mut [f32], line: &mut [f32], w: usize, h: usize, radius: usize) {
    if radius == 0 || w < 2 || h < 2 {
        return;
    }
    let r = radius.min(w - 1).min(h - 1);
    let inv_k = 1.0 / ((2 * r + 1) as f32);

    for _pass in 0..2 {
        // Horizontal
        for y in 0..h {
            let row = y * w * 3;
            let mut sr = buf[row] * ((r + 1) as f32);
            let mut sg = buf[row + 1] * ((r + 1) as f32);
            let mut sb = buf[row + 2] * ((r + 1) as f32);
            for k in 1..=r {
                let idx = row + k.min(w - 1) * 3;
                sr += buf[idx];
                sg += buf[idx + 1];
                sb += buf[idx + 2];
            }
            for x in 0..w {
                let li = x * 3;
                line[li] = sr * inv_k;
                line[li + 1] = sg * inv_k;
                line[li + 2] = sb * inv_k;
                let sub_x = x.saturating_sub(r);
                let add_x = (x + r + 1).min(w - 1);
                let si = row + sub_x * 3;
                let ai = row + add_x * 3;
                sr += buf[ai] - buf[si];
                sg += buf[ai + 1] - buf[si + 1];
                sb += buf[ai + 2] - buf[si + 2];
            }
            buf[row..row + w * 3].copy_from_slice(&line[..w * 3]);
        }

        // Vertical
        for x in 0..w {
            let col = x * 3;
            let mut sr = buf[col] * ((r + 1) as f32);
            let mut sg = buf[col + 1] * ((r + 1) as f32);
            let mut sb = buf[col + 2] * ((r + 1) as f32);
            for k in 1..=r {
                let idx = (k.min(h - 1) * w + x) * 3;
                sr += buf[idx];
                sg += buf[idx + 1];
                sb += buf[idx + 2];
            }
            for y in 0..h {
                let li = y * 3;
                line[li] = sr * inv_k;
                line[li + 1] = sg * inv_k;
                line[li + 2] = sb * inv_k;
                let sub_y = y.saturating_sub(r);
                let add_y = (y + r + 1).min(h - 1);
                let si = (sub_y * w + x) * 3;
                let ai = (add_y * w + x) * 3;
                sr += buf[ai] - buf[si];
                sg += buf[ai + 1] - buf[si + 1];
                sb += buf[ai + 2] - buf[si + 2];
            }
            for y in 0..h {
                let di = (y * w + x) * 3;
                let li = y * 3;
                buf[di] = line[li];
                buf[di + 1] = line[li + 1];
                buf[di + 2] = line[li + 2];
            }
        }
    }
}

/// Optional vertical CCD highlight smear for extreme saturated highlights only (disabled by default).
/// Uses a tiny 1D per-column accumulator (`w * 3` floats = ~48 KB at 4032px).
fn apply_ccd_highlight_smear(rgba: &mut [u8], w: usize, h: usize, strength: f32) {
    let col_len = w * 3;
    SCRATCH.with(|cell| {
        let mut guard = cell.borrow_mut();
        let pool = &mut *guard;
        if pool.smear_col.len() < col_len {
            pool.smear_col.resize(col_len, 0.0);
        }
        let cols = &mut pool.smear_col[..col_len];
        cols.fill(0.0);

        for y in 0..h {
            let row = y * w * 4;
            for x in 0..w {
                let i = row + x * 4;
                let r = rgba[i] as f32;
                let g = rgba[i + 1] as f32;
                let b = rgba[i + 2] as f32;
                let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                if lum > 246.0 {
                    let ex = (lum - 246.0) / 9.0;
                    let ci = x * 3;
                    cols[ci] += r * ex;
                    cols[ci + 1] += g * ex;
                    cols[ci + 2] += b * ex;
                }
            }
        }

        let norm = (strength * 0.28) / (h as f32).max(1.0);
        for c in cols.iter_mut() {
            *c = (*c * norm).min(95.0);
        }

        for y in 0..h {
            let row = y * w * 4;
            for x in 0..w {
                let ci = x * 3;
                let sr = cols[ci];
                let sg = cols[ci + 1];
                let sb = cols[ci + 2];
                if sr + sg + sb > 0.25 {
                    let i = row + x * 4;
                    rgba[i] = (rgba[i] as f32 + sr).min(255.0) as u8;
                    rgba[i + 1] = (rgba[i + 1] as f32 + sg).min(255.0) as u8;
                    rgba[i + 2] = (rgba[i + 2] as f32 + sb).min(255.0) as u8;
                }
            }
        }
    });
}

/// Restrained 3x3 unsharp mask using a 3-row rolling ring buffer (`3 * w * 3` bytes = ~36 KB at 12 MP).
/// Zero full-resolution intermediate image allocation.
fn apply_ring_buffer_sharpen(rgba: &mut [u8], w: usize, h: usize, amount: f32, threshold: f32) {
    if w < 3 || h < 3 {
        return;
    }
    let row_stride = w * 3;
    let ring_len = 3 * row_stride;
    let thresh_255 = threshold * 255.0;

    SCRATCH.with(|cell| {
        let mut guard = cell.borrow_mut();
        let pool = &mut *guard;
        if pool.ring.len() < ring_len {
            pool.ring.resize(ring_len, 0);
        }
        let ring = &mut pool.ring[..ring_len];

        let load_row = |dst: &mut [u8], src_rgba: &[u8], y: usize| {
            let src_off = y * w * 4;
            for x in 0..w {
                dst[x * 3] = src_rgba[src_off + x * 4];
                dst[x * 3 + 1] = src_rgba[src_off + x * 4 + 1];
                dst[x * 3 + 2] = src_rgba[src_off + x * 4 + 2];
            }
        };

        // Prime ring with rows 0, 0, 1
        load_row(&mut ring[0..row_stride], rgba, 0);
        let (r0, rest) = ring.split_at_mut(row_stride);
        rest[0..row_stride].copy_from_slice(r0);
        load_row(&mut ring[2 * row_stride..3 * row_stride], rgba, 1);

        for y in 0..h {
            let prev_slot = (y % 3) * row_stride;
            let curr_slot = ((y + 1) % 3) * row_stride;
            let next_slot = ((y + 2) % 3) * row_stride;
            let dst_row = y * w * 4;

            for x in 0..w {
                let xm = x.saturating_sub(1);
                let xp = (x + 1).min(w - 1);
                for ch in 0..3 {
                    let c = ring[curr_slot + x * 3 + ch] as f32;
                    let avg = (ring[prev_slot + xm * 3 + ch] as f32
                        + ring[prev_slot + x * 3 + ch] as f32 * 2.0
                        + ring[prev_slot + xp * 3 + ch] as f32
                        + ring[curr_slot + xm * 3 + ch] as f32 * 2.0
                        + c * 4.0
                        + ring[curr_slot + xp * 3 + ch] as f32 * 2.0
                        + ring[next_slot + xm * 3 + ch] as f32
                        + ring[next_slot + x * 3 + ch] as f32 * 2.0
                        + ring[next_slot + xp * 3 + ch] as f32)
                        * (1.0 / 16.0);
                    let diff = c - avg;
                    if diff.abs() > thresh_255 {
                        rgba[dst_row + x * 4 + ch] = (c + diff * amount).clamp(0.0, 255.0) as u8;
                    }
                }
            }

            // Advance rolling ring buffer by loading row (y + 2) into the oldest slot (prev_slot)
            let next_y = (y + 2).min(h - 1);
            load_row(&mut ring[prev_slot..prev_slot + row_stride], rgba, next_y);
        }
    });
}

/// Deterministic, signal-dependent CCD noise pass (in-place, 0 extra buffers):
/// - Shot noise proportional to sqrt(luma)
/// - Read noise concentrated in deep shadows (1 - luma)^2
/// - Separate luma & chroma noise
/// - Optional deterministic fixed-pattern column/row bias
fn apply_ccd_noise_inplace(rgba: &mut [u8], w: usize, h: usize, p: &ImagingParams) {
    let seed = p.noise_seed;
    let shot_amp = p.noise_amount * 28.0;
    let read_amp = p.read_noise * 22.0;
    let chroma_w = p.noise_chroma;
    let fpn_amp = p.fixed_pattern_noise * 12.0;

    for y in 0..h {
        let row = y * w * 4;
        let row_fpn = if fpn_amp > 1e-4 {
            (hash_unit(0x9E37_79B9, y as u32, seed) - 0.5) * fpn_amp * 0.5
        } else {
            0.0
        };

        for x in 0..w {
            let i = row + x * 4;
            let r = rgba[i] as f32;
            let g = rgba[i + 1] as f32;
            let b = rgba[i + 2] as f32;
            let luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) * (1.0 / 255.0);

            let sigma = luma.sqrt() * shot_amp + (1.0 - luma) * (1.0 - luma) * read_amp;
            let n_luma = (hash_unit(x as u32, y as u32, seed) - 0.5) * 2.0 * sigma;

            let col_fpn = if fpn_amp > 1e-4 {
                (hash_unit(x as u32, 0x85EB_CA6B, seed) - 0.5) * fpn_amp + row_fpn
            } else {
                0.0
            };

            let (nr, ng, nb) = if chroma_w > 1e-4 {
                let cr = (hash_unit(x as u32, y as u32, seed ^ 0xA5A5_1357) - 0.5) * 2.0 * sigma * chroma_w;
                let cb = (hash_unit(x as u32, y as u32, seed ^ 0x5A5A_9753) - 0.5) * 2.0 * sigma * chroma_w;
                (n_luma + cr + col_fpn, n_luma - (cr + cb) * 0.35 + col_fpn, n_luma + cb + col_fpn)
            } else {
                (n_luma + col_fpn, n_luma + col_fpn, n_luma + col_fpn)
            };

            rgba[i] = (r + nr).clamp(0.0, 255.0) as u8;
            rgba[i + 1] = (g + ng).clamp(0.0, 255.0) as u8;
            rgba[i + 2] = (b + nb).clamp(0.0, 255.0) as u8;
        }
    }
}

#[inline(always)]
fn hash_unit(x: u32, y: u32, seed: u32) -> f32 {
    let mut h = x
        .wrapping_mul(0x9E37_79B1)
        .wrapping_add(y.wrapping_mul(0x85EB_CA77))
        .wrapping_add(seed.wrapping_mul(0xC2B2_AE3D));
    h ^= h >> 15;
    h = h.wrapping_mul(0x2C1B_3C6D);
    h ^= h >> 12;
    h = h.wrapping_mul(0x297A_2D39);
    h ^= h >> 15;
    (h as f32) * (1.0 / 4294967296.0)
}

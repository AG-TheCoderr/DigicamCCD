pub mod encoder;
pub mod imaging;
pub mod pipeline;

use std::cell::RefCell;

use encoder::{encode_jpeg, encode_png, ImageMetadata};
use imaging::{process_rgba, release_scratch_buffers, ImagingParams};
use pipeline::{crop_and_downsample_rgba, orient_rgba};

thread_local! {
    static LAST_OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static LAST_DIMS: RefCell<(u32, u32)> = const { RefCell::new((0, 0)) };
    static LAST_ERROR_CODE: RefCell<i32> = const { RefCell::new(0) };
}

#[no_mangle]
pub extern "C" fn wasm_alloc(len: usize) -> *mut u8 {
    if len == 0 || len > (pipeline::MAX_PIXELS * 4 + 4096) {
        LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -2);
        return std::ptr::null_mut();
    }
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn wasm_dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        let _ = Vec::from_raw_parts(ptr, 0, len);
    }
}

/// Release thread-local output and scratch buffers to minimize retained memory after capture.
#[no_mangle]
pub extern "C" fn wasm_release_buffers() {
    LAST_OUTPUT.with(|b| *b.borrow_mut() = Vec::new());
    release_scratch_buffers();
}

#[no_mangle]
pub extern "C" fn wasm_last_output_ptr() -> *const u8 {
    LAST_OUTPUT.with(|b| b.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn wasm_last_output_len() -> usize {
    LAST_OUTPUT.with(|b| b.borrow().len())
}

#[no_mangle]
pub extern "C" fn wasm_last_out_width() -> u32 {
    LAST_DIMS.with(|d| d.borrow().0)
}

#[no_mangle]
pub extern "C" fn wasm_last_out_height() -> u32 {
    LAST_DIMS.with(|d| d.borrow().1)
}

#[no_mangle]
pub extern "C" fn wasm_last_error_code() -> i32 {
    LAST_ERROR_CODE.with(|e| *e.borrow())
}

/// Rotate/flip RGBA buffer in WASM. Returns output byte length or 0 on error.
#[no_mangle]
pub unsafe extern "C" fn wasm_orient_rgba(
    src_ptr: *const u8,
    width: u32,
    height: u32,
    rotation_deg: u16,
    flip_h: u8,
    flip_v: u8,
) -> usize {
    LAST_ERROR_CODE.with(|e| *e.borrow_mut() = 0);
    if src_ptr.is_null() || width == 0 || height == 0 {
        LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -1);
        return 0;
    }
    let len = match (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
    {
        Some(l) => l,
        None => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -2);
            return 0;
        }
    };
    let src = std::slice::from_raw_parts(src_ptr, len);
    match orient_rgba(src, width, height, rotation_deg, flip_h != 0, flip_v != 0) {
        Ok((out, ow, oh)) => {
            let out_len = out.len();
            LAST_DIMS.with(|d| *d.borrow_mut() = (ow, oh));
            LAST_OUTPUT.with(|b| *b.borrow_mut() = out);
            out_len
        }
        Err(code) => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = code);
            0
        }
    }
}

/// Center-crop to aspect ratio and antialiased-downsample RGBA8 in WASM (never upscales or stretches).
#[no_mangle]
pub unsafe extern "C" fn wasm_crop_downsample_rgba(
    src_ptr: *const u8,
    width: u32,
    height: u32,
    max_w: u32,
    max_h: u32,
    aspect_num: u32,
    aspect_den: u32,
) -> usize {
    LAST_ERROR_CODE.with(|e| *e.borrow_mut() = 0);
    if src_ptr.is_null() || width == 0 || height == 0 {
        LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -1);
        return 0;
    }
    let len = match (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
    {
        Some(l) => l,
        None => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -2);
            return 0;
        }
    };
    let src = std::slice::from_raw_parts(src_ptr, len);
    match crop_and_downsample_rgba(src, width, height, max_w, max_h, aspect_num, aspect_den) {
        Ok((out, ow, oh)) => {
            let out_len = out.len();
            LAST_DIMS.with(|d| *d.borrow_mut() = (ow, oh));
            LAST_OUTPUT.with(|b| *b.borrow_mut() = out);
            out_len
        }
        Err(code) => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = code);
            0
        }
    }
}

/// Run full CCD imaging pipeline in-place on an RGBA buffer in WASM linear memory.
/// Returns 1 on success, 0 on validation error (see wasm_last_error_code).
#[no_mangle]
pub unsafe extern "C" fn wasm_process_imaging(
    rgba_ptr: *mut u8,
    width: u32,
    height: u32,
    params_ptr: *const f32,
    params_len: usize,
    lut_ptr: *const u8,
    lut_len: usize,
) -> u32 {
    LAST_ERROR_CODE.with(|e| *e.borrow_mut() = 0);
    if rgba_ptr.is_null() || params_ptr.is_null() || width == 0 || height == 0 {
        LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -1);
        return 0;
    }
    let px_bytes = match (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
    {
        Some(l) => l,
        None => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -2);
            return 0;
        }
    };
    let params_slice = std::slice::from_raw_parts(params_ptr, params_len);
    let params = match ImagingParams::from_slice_validated(params_slice) {
        Ok(p) => p,
        Err(code) => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = code);
            return 0;
        }
    };
    let rgba = std::slice::from_raw_parts_mut(rgba_ptr, px_bytes);
    let lut = if !lut_ptr.is_null() && lut_len >= 768 {
        Some(std::slice::from_raw_parts(lut_ptr, lut_len))
    } else {
        None
    };
    match process_rgba(rgba, width, height, &params, lut) {
        Ok(()) => 1,
        Err(code) => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = code);
            0
        }
    }
}

/// Encode RGBA buffer to full-resolution PNG with optional `key=value\n` metadata.
#[no_mangle]
pub unsafe extern "C" fn wasm_encode_png(
    rgba_ptr: *const u8,
    width: u32,
    height: u32,
    meta_ptr: *const u8,
    meta_len: usize,
) -> usize {
    LAST_ERROR_CODE.with(|e| *e.borrow_mut() = 0);
    if rgba_ptr.is_null() || width == 0 || height == 0 {
        LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -1);
        return 0;
    }
    let px_bytes = match (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
    {
        Some(l) => l,
        None => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -2);
            return 0;
        }
    };
    let rgba = std::slice::from_raw_parts(rgba_ptr, px_bytes);
    let meta = parse_meta(meta_ptr, meta_len);
    match encode_png(rgba, width, height, &meta) {
        Ok(encoded) => {
            let out_len = encoded.len();
            LAST_OUTPUT.with(|b| *b.borrow_mut() = encoded);
            out_len
        }
        Err(code) => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = code);
            0
        }
    }
}

/// Encode RGBA buffer to full-resolution Baseline JPEG with EXIF IFD0 + ExifIFD metadata.
#[no_mangle]
pub unsafe extern "C" fn wasm_encode_jpeg(
    rgba_ptr: *const u8,
    width: u32,
    height: u32,
    quality: u8,
    meta_ptr: *const u8,
    meta_len: usize,
) -> usize {
    LAST_ERROR_CODE.with(|e| *e.borrow_mut() = 0);
    if rgba_ptr.is_null() || width == 0 || height == 0 {
        LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -1);
        return 0;
    }
    let px_bytes = match (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
    {
        Some(l) => l,
        None => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = -2);
            return 0;
        }
    };
    let rgba = std::slice::from_raw_parts(rgba_ptr, px_bytes);
    let meta = parse_meta(meta_ptr, meta_len);
    match encode_jpeg(rgba, width, height, quality, &meta) {
        Ok(encoded) => {
            let out_len = encoded.len();
            LAST_OUTPUT.with(|b| *b.borrow_mut() = encoded);
            out_len
        }
        Err(code) => {
            LAST_ERROR_CODE.with(|e| *e.borrow_mut() = code);
            0
        }
    }
}

unsafe fn parse_meta(meta_ptr: *const u8, meta_len: usize) -> ImageMetadata {
    if meta_ptr.is_null() || meta_len == 0 {
        return ImageMetadata::default();
    }
    let bytes = std::slice::from_raw_parts(meta_ptr, meta_len);
    match std::str::from_utf8(bytes) {
        Ok(s) => ImageMetadata::parse_kv(s),
        Err(_) => ImageMetadata::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rgba(w: u32, h: u32) -> Vec<u8> {
        let mut out = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let i = ((y * w + x) * 4) as usize;
                out[i] = ((x * 255) / w.max(1)) as u8;
                out[i + 1] = ((y * 255) / h.max(1)) as u8;
                out[i + 2] = 128;
                out[i + 3] = 255;
            }
        }
        out
    }

    #[test]
    fn orient_rotates_90_cw_accurately() {
        let mut src = vec![0u8; 2 * 3 * 4];
        src[0..4].copy_from_slice(&[255, 0, 0, 255]);
        let (out, ow, oh) = orient_rgba(&src, 2, 3, 90, false, false).unwrap();
        assert_eq!((ow, oh), (3, 2));
        let di = (0 * 3 + 2) * 4;
        assert_eq!(&out[di..di + 4], &[255, 0, 0, 255]);
    }

    #[test]
    fn imaging_neutral_identity_fast_path_preserves_exact_bytes() {
        let mut buf = sample_rgba(32, 32);
        let original = buf.clone();
        let params = ImagingParams::default();
        assert!(params.is_neutral(false));
        process_rgba(&mut buf, 32, 32, &params, None).unwrap();
        assert_eq!(buf, original);
    }

    #[test]
    fn imaging_color_matrix_and_effects_modify_pixels_deterministically() {
        let mut buf1 = sample_rgba(32, 32);
        let mut buf2 = buf1.clone();
        let original = buf1.clone();
        let mut params = ImagingParams::default();
        params.color_matrix = [
            0.299, 0.587, 0.114, 0.299, 0.587, 0.114, 0.299, 0.587, 0.114,
        ];
        params.bloom_strength = 0.35;
        params.halation_strength = 0.2;
        params.diffusion_strength = 0.2;
        params.sharpen_amount = 0.4;
        params.noise_amount = 0.15;
        params.read_noise = 0.1;
        params.fixed_pattern_noise = 0.05;
        params.noise_seed = 77;
        params.lens_vignette_strength = 0.4;

        process_rgba(&mut buf1, 32, 32, &params, None).unwrap();
        process_rgba(&mut buf2, 32, 32, &params, None).unwrap();
        assert_ne!(buf1, original);
        assert_eq!(buf1, buf2);
        for px in buf1.chunks_exact(4) {
            assert_eq!(px[3], 255);
        }
    }

    #[test]
    fn imaging_rejects_nonfinite_params_and_zero_dims() {
        let mut bad = [0.0f32; 26];
        bad[9] = f32::NAN;
        assert!(ImagingParams::from_slice_validated(&bad).is_err());

        let mut buf = vec![0u8; 16];
        let params = ImagingParams::default();
        assert!(process_rgba(&mut buf, 0, 4, &params, None).is_err());
    }

    #[test]
    fn png_encoder_produces_valid_signature_and_metadata() {
        let buf = sample_rgba(16, 16);
        let meta = ImageMetadata::parse_kv("Software=HeadlessCameraEngine/0.3\nMake=TestCam");
        let png = encode_png(&buf, 16, 16, &meta).unwrap();
        assert_eq!(&png[0..8], &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        assert!(png
            .windows(b"HeadlessCameraEngine/0.3".len())
            .any(|w| w == b"HeadlessCameraEngine/0.3"));
        assert_eq!(&png[png.len() - 8..png.len() - 4], b"IEND");
    }

    #[test]
    fn jpeg_encoder_writes_exif_ifd_with_iso_and_exposure_time() {
        let buf = sample_rgba(25, 19);
        let meta = ImageMetadata::parse_kv(
            "Make=TestVendor\nModel=UnitSensor\nOrientation=1\nExposureTime=1/125\nISOSpeedRatings=400\nProcessingProfile={\"bloom\":0.2}",
        );
        let jpg = encode_jpeg(&buf, 25, 19, 92, &meta).unwrap();
        assert_eq!(&jpg[0..2], &[0xFF, 0xD8]);
        assert_eq!(&jpg[jpg.len() - 2..], &[0xFF, 0xD9]);
        assert!(jpg.windows(b"Exif\0\0".len()).any(|w| w == b"Exif\0\0"));
        assert!(jpg.windows(b"ASCII\0\0\0".len()).any(|w| w == b"ASCII\0\0\0"));
    }

    #[test]
    fn tiled_lens_warp_has_no_tile_seams() {
        // Smooth horizontal gradient across tile boundary x=64 on 128x128 image
        let mut buf = sample_rgba(128, 128);
        let mut params = ImagingParams::default();
        params.lens_distortion_k1 = -0.12;
        params.lens_chromatic_aberration = 0.01;
        process_rgba(&mut buf, 128, 128, &params, None).unwrap();
        // Check continuity across x=63 -> x=64 and y=63 -> y=64 tile boundaries
        for y in 8..120 {
            let a = buf[(y * 128 + 63) * 4] as i32;
            let b = buf[(y * 128 + 64) * 4] as i32;
            assert!((a - b).abs() <= 6, "Tile seam at y={y}: {a} vs {b}");
        }
        for x in 8..120 {
            let a = buf[(63 * 128 + x) * 4 + 1] as i32;
            let b = buf[(64 * 128 + x) * 4 + 1] as i32;
            assert!((a - b).abs() <= 6, "Tile seam at x={x}: {a} vs {b}");
        }
    }

    #[test]
    fn crop_and_downsample_respects_aspect_ratio_and_never_upscales() {
        let src = sample_rgba(160, 90); // 16:9
        // Request 4:3 at 800x600 -> must crop to 120x90 and NOT upscale!
        let (out, ow, oh) = crop_and_downsample_rgba(&src, 160, 90, 800, 600, 4, 3).unwrap();
        assert_eq!((ow, oh), (120, 90));
        assert_eq!(out.len(), 120 * 90 * 4);

        // Request 1:1 at 40x40 -> crop 90x90 then downsample to 40x40
        let (out2, ow2, oh2) = crop_and_downsample_rgba(&src, 160, 90, 40, 40, 1, 1).unwrap();
        assert_eq!((ow2, oh2), (40, 40));
        assert_eq!(out2.len(), 40 * 40 * 4);
    }

    #[test]
    fn ccd_highlight_smear_only_triggers_on_extreme_highlights() {
        let mut dark = vec![40u8; 32 * 32 * 4];
        for px in dark.chunks_exact_mut(4) {
            px[3] = 255;
        }
        let orig_dark = dark.clone();
        let mut params = ImagingParams::default();
        params.smear_strength = 0.8;
        process_rgba(&mut dark, 32, 32, &params, None).unwrap();
        assert_eq!(dark, orig_dark, "Smear must not alter non-highlight pixels");

        // Place an extreme highlight (255,255,255) in column 16
        for y in 12..20 {
            let i = (y * 32 + 16) * 4;
            dark[i] = 255;
            dark[i + 1] = 255;
            dark[i + 2] = 255;
        }
        process_rgba(&mut dark, 32, 32, &params, None).unwrap();
        assert!(dark[(2 * 32 + 16) * 4] > 40, "Vertical smear should brighten highlight column");
        assert_eq!(dark[(2 * 32 + 4) * 4], 40, "Non-highlight column must stay untouched");
    }
}

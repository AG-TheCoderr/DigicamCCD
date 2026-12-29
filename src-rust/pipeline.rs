/// Maximum pixel count allowed in a single WASM frame operation (64 MP cap for memory safety).
pub const MAX_PIXELS: usize = 64_000_000;

/// Validate dimensions and byte length for an RGBA8 buffer.
pub fn validate_rgba_dims(width: u32, height: u32, byte_len: usize) -> Result<usize, i32> {
    if width == 0 || height == 0 {
        return Err(-1); // Invalid dimensions
    }
    let px = (width as usize).checked_mul(height as usize).ok_or(-2)?;
    if px > MAX_PIXELS {
        return Err(-2); // Unsafe allocation
    }
    let expected = px.checked_mul(4).ok_or(-2)?;
    if byte_len < expected {
        return Err(-3); // Buffer too small
    }
    Ok(expected)
}

/// Orientation correction for RGBA8 frames (0, 90, 180, 270 deg CW + optional mirror).
pub fn orient_rgba(
    src: &[u8],
    width: u32,
    height: u32,
    rotation_deg: u16,
    flip_h: bool,
    flip_v: bool,
) -> Result<(Vec<u8>, u32, u32), i32> {
    let expected = validate_rgba_dims(width, height, src.len())?;
    let w = width as usize;
    let h = height as usize;

    let rot = rotation_deg % 360;
    if rot != 0 && rot != 90 && rot != 180 && rot != 270 {
        return Err(-4); // Unsupported rotation angle
    }
    if rot == 0 && !flip_h && !flip_v {
        return Ok((src[..expected].to_vec(), width, height));
    }

    let (out_w, out_h) = match rot {
        90 | 270 => (h, w),
        _ => (w, h),
    };

    let mut dst = vec![0u8; out_w * out_h * 4];

    for sy in 0..h {
        let fy = if flip_v { h - 1 - sy } else { sy };
        for sx in 0..w {
            let fx = if flip_h { w - 1 - sx } else { sx };
            let (dx, dy) = match rot {
                90 => (h - 1 - fy, fx),
                180 => (w - 1 - fx, h - 1 - fy),
                270 => (fy, w - 1 - fx),
                _ => (fx, fy),
            };
            let si = (sy * w + sx) * 4;
            let di = (dy * out_w + dx) * 4;
            dst[di..di + 4].copy_from_slice(&src[si..si + 4]);
        }
    }

    Ok((dst, out_w as u32, out_h as u32))
}

/// Center-crop to requested aspect ratio (if aspect_num > 0 && aspect_den > 0) and
/// downsample using an antialiased area-weighted resampler.
/// Never upscales beyond the cropped source dimensions and never stretches aspect ratio.
pub fn crop_and_downsample_rgba(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    max_w: u32,
    max_h: u32,
    aspect_num: u32,
    aspect_den: u32,
) -> Result<(Vec<u8>, u32, u32), i32> {
    let _ = validate_rgba_dims(src_w, src_h, src.len())?;
    let sw = src_w as usize;
    let sh = src_h as usize;

    // 1. Center crop to requested aspect ratio (without stretching)
    let (crop_x, crop_y, crop_w, crop_h) = if aspect_num > 0 && aspect_den > 0 {
        let target_ratio = (aspect_num as f64) / (aspect_den as f64);
        let src_ratio = (sw as f64) / (sh as f64);
        if (src_ratio - target_ratio).abs() < 1e-4 {
            (0usize, 0usize, sw, sh)
        } else if src_ratio > target_ratio {
            // Source is wider than target -> crop width symmetrically
            let cw = ((sh as f64) * target_ratio).round().clamp(1.0, sw as f64) as usize;
            let cx = (sw - cw) / 2;
            (cx, 0, cw, sh)
        } else {
            // Source is taller than target -> crop height symmetrically
            let ch = ((sw as f64) / target_ratio).round().clamp(1.0, sh as f64) as usize;
            let cy = (sh - ch) / 2;
            (0, cy, sw, ch)
        }
    } else {
        (0usize, 0usize, sw, sh)
    };

    // 2. Compute honest output dimensions (never upscale!)
    let (dst_w, dst_h) = if max_w > 0 && max_h > 0 {
        let scale_w = (max_w as f64) / (crop_w as f64);
        let scale_h = (max_h as f64) / (crop_h as f64);
        let scale = scale_w.min(scale_h).min(1.0); // Strict <= 1.0: never upscale
        let dw = ((crop_w as f64) * scale).round().max(1.0) as usize;
        let dh = ((crop_h as f64) * scale).round().max(1.0) as usize;
        (dw, dh)
    } else {
        (crop_w, crop_h)
    };

    // Fast path: no crop and no resize needed
    if crop_x == 0 && crop_y == 0 && crop_w == sw && crop_h == sh && dst_w == sw && dst_h == sh {
        return Ok((src[..sw * sh * 4].to_vec(), src_w, src_h));
    }

    // Fast path: crop only (1:1 pixel copy, zero interpolation blur)
    if dst_w == crop_w && dst_h == crop_h {
        let mut out = vec![0u8; dst_w * dst_h * 4];
        for y in 0..dst_h {
            let src_off = ((crop_y + y) * sw + crop_x) * 4;
            let dst_off = y * dst_w * 4;
            out[dst_off..dst_off + dst_w * 4].copy_from_slice(&src[src_off..src_off + dst_w * 4]);
        }
        return Ok((out, dst_w as u32, dst_h as u32));
    }

    // 3. Antialiased exact area-averaging (box) downsampler using a rolling horizontal strip buffer.
    // Replaces the full crop_h * dst_w * 4 allocation (~19 MiB at 12 MP -> 2 MP) with ~25-40 KiB.
    let x_scale = (crop_w as f64) / (dst_w as f64);
    let y_scale = (crop_h as f64) / (dst_h as f64);
    let strip_rows = (y_scale.ceil() as usize + 2).min(crop_h).max(1);
    let mut strip = vec![0u8; strip_rows * dst_w * 4];
    let mut strip_row_ids = vec![usize::MAX; strip_rows];

    // Precompute horizontal span tables
    let mut x_starts = Vec::with_capacity(dst_w);
    let mut x_ends = Vec::with_capacity(dst_w);
    for dx in 0..dst_w {
        x_starts.push((dx as f64) * x_scale);
        x_ends.push(((dx + 1) as f64) * x_scale);
    }

    let mut out = vec![0u8; dst_w * dst_h * 4];
    let mut acc_r = vec![0.0f64; dst_w];
    let mut acc_g = vec![0.0f64; dst_w];
    let mut acc_b = vec![0.0f64; dst_w];

    for dy in 0..dst_h {
        let y0 = (dy as f64) * y_scale;
        let y1 = ((dy + 1) as f64) * y_scale;
        let iy0 = (y0.floor() as usize).min(crop_h - 1);
        let iy1 = ((y1.ceil() as usize).saturating_sub(1)).min(crop_h - 1);

        for dx in 0..dst_w {
            acc_r[dx] = 0.0;
            acc_g[dx] = 0.0;
            acc_b[dx] = 0.0;
        }
        let mut wsum_y = 0.0f64;

        for iy in iy0..=iy1 {
            let top = (iy as f64).max(y0);
            let bot = ((iy + 1) as f64).min(y1);
            let wy = (bot - top).max(0.0);
            if wy <= 0.0 {
                continue;
            }
            wsum_y += wy;

            let slot = iy % strip_rows;
            let slot_off = slot * dst_w * 4;
            if strip_row_ids[slot] != iy {
                let row_src = (crop_y + iy) * sw;
                for dx in 0..dst_w {
                    let x0 = x_starts[dx];
                    let x1 = x_ends[dx];
                    let ix0 = (x0.floor() as usize).min(crop_w - 1);
                    let ix1 = ((x1.ceil() as usize).saturating_sub(1)).min(crop_w - 1);
                    let mut r = 0.0f64;
                    let mut g = 0.0f64;
                    let mut b = 0.0f64;
                    let mut wsum_x = 0.0f64;
                    for ix in ix0..=ix1 {
                        let left = (ix as f64).max(x0);
                        let right = ((ix + 1) as f64).min(x1);
                        let wx = (right - left).max(0.0);
                        if wx > 0.0 {
                            let si = (row_src + crop_x + ix) * 4;
                            r += (src[si] as f64) * wx;
                            g += (src[si + 1] as f64) * wx;
                            b += (src[si + 2] as f64) * wx;
                            wsum_x += wx;
                        }
                    }
                    let inv_x = if wsum_x > 0.0 { 1.0 / wsum_x } else { 0.0 };
                    let di = slot_off + dx * 4;
                    strip[di] = (r * inv_x).round().clamp(0.0, 255.0) as u8;
                    strip[di + 1] = (g * inv_x).round().clamp(0.0, 255.0) as u8;
                    strip[di + 2] = (b * inv_x).round().clamp(0.0, 255.0) as u8;
                    strip[di + 3] = 255;
                }
                strip_row_ids[slot] = iy;
            }

            for dx in 0..dst_w {
                let si = slot_off + dx * 4;
                acc_r[dx] += (strip[si] as f64) * wy;
                acc_g[dx] += (strip[si + 1] as f64) * wy;
                acc_b[dx] += (strip[si + 2] as f64) * wy;
            }
        }

        let inv_y = if wsum_y > 0.0 { 1.0 / wsum_y } else { 0.0 };
        let dst_row = dy * dst_w * 4;
        for dx in 0..dst_w {
            let di = dst_row + dx * 4;
            out[di] = (acc_r[dx] * inv_y).round().clamp(0.0, 255.0) as u8;
            out[di + 1] = (acc_g[dx] * inv_y).round().clamp(0.0, 255.0) as u8;
            out[di + 2] = (acc_b[dx] * inv_y).round().clamp(0.0, 255.0) as u8;
            out[di + 3] = 255;
        }
    }

    Ok((out, dst_w as u32, dst_h as u32))
}
